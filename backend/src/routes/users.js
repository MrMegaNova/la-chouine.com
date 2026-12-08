'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const { query } = require('../db');
const { requireAuth, signToken } = require('../middleware/auth');
const moderation = require('../services/moderation');
const { deleteAccountLimiter, changePasswordLimiter } = require('../middleware/rateLimiter');
const accountRemoval = require('../realtime/accountRemoval');
const { validatePassword } = require('../services/passwordPolicy');
const { listAchievements } = require('../services/achievements');
const { STATS_JOIN, STATS_COLUMNS, formatStats } = require('../services/playerStats');
const { ensureInviteCode, inviteUrl } = require('../services/invitations');
const { isUuid } = require('../services/uuid');
const config = require('../config');

const router = express.Router();

// ─── GET /api/users/me ────────────────────────────────────────────────────────

router.get('/me', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT u.id, u.username, u.email, u.created_at, u.avatar, u.is_admin, u.tournament_emails, u.tournament_announcements, u.chat_enabled,
              u.password_hash IS NOT NULL AS has_password,
              ARRAY(SELECT provider FROM user_identities i WHERE i.user_id = u.id ORDER BY provider) AS providers,
              u.rating_classic, u.rating_mondoubleau,
              ${STATS_COLUMNS}
       FROM users u
       ${STATS_JOIN}
       WHERE u.id = $1`,
      [req.user.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Utilisateur introuvable.' });
    const u = rows[0];
    res.json({
      id: u.id,
      username: u.username,
      email: u.email,
      joined: u.created_at,
      avatar: u.avatar || null,
      isAdmin: u.is_admin, // tableau de bord (#311)
      // Connexion avec Google, Facebook ou Apple : comptes rattachés, et
      // mot de passe défini ou non (sinon, « Mot de passe oublié » en crée un).
      hasPassword: u.has_password,
      providers: u.providers,
      // Emails des tournois (#345) : rappel avant un tournoi auquel on est
      // inscrit, annonce de chaque nouveau tournoi.
      tournamentEmails: u.tournament_emails,
      tournamentAnnouncements: u.tournament_announcements,
      chatEnabled: u.chat_enabled, // chat en partie (#360)
      stats: formatStats(u),
      ratings: {
        classic: Number(u.rating_classic),
        mondoubleau: Number(u.rating_mondoubleau),
      },
      achievements: await listAchievements(query, u.id), // badges débloqués (#217)
      // Sanctions en cours et notifications non lues (#360).
      moderation: await moderation.moderationFor(u.id, query),
    });
  } catch (err) {
    req.log.error({ err }, 'GET /users/me');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// ─── POST /api/users/me/sanctions/:id/seen ─────────────────────────────────────
// Le joueur a lu la notification d'une sanction (#360).

router.post('/me/sanctions/:id/seen', requireAuth, async (req, res) => {
  if (!/^\d{1,18}$/.test(req.params.id)) return res.status(404).json({ error: 'Sanction introuvable.' });
  try {
    await moderation.markSeen(req.user.id, req.params.id, query);
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, 'POST /users/me/sanctions/:id/seen');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// ─── PUT /api/users/me/preferences ────────────────────────────────────────────
// Préférences du joueur : emails des tournois (#345), chat en partie (#360). Chaque champ est
// facultatif ; ceux absents gardent leur valeur. Renvoie les deux valeurs.

const PREFERENCES = {
  tournamentEmails: 'tournament_emails',
  tournamentAnnouncements: 'tournament_announcements',
  chatEnabled: 'chat_enabled', // chat en partie (#360)
};

router.put('/me/preferences', requireAuth, async (req, res) => {
  const body = req.body || {};
  const keys = Object.keys(PREFERENCES).filter(k => body[k] !== undefined);
  if (!keys.length || keys.some(k => typeof body[k] !== 'boolean')) {
    return res.status(422).json({ error: 'Préférence invalide.' });
  }
  try {
    const sets = keys.map((k, i) => `${PREFERENCES[k]} = $${i + 2}`).join(', ');
    const { rows } = await query(
      `UPDATE users SET ${sets} WHERE id = $1 RETURNING tournament_emails, tournament_announcements, chat_enabled`,
      [req.user.id, ...keys.map(k => body[k])]);
    if (!rows.length) return res.status(404).json({ error: 'Utilisateur introuvable.' });
    res.json({
      tournamentEmails: rows[0].tournament_emails,
      tournamentAnnouncements: rows[0].tournament_announcements,
      chatEnabled: rows[0].chat_enabled,
    });
  } catch (err) {
    req.log.error({ err }, 'PUT /users/me/preferences');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// ─── GET /api/users/me/invitation ─────────────────────────────────────────────

// Lien d'invitation personnel (#295) et nombre d'invités au compte vérifié.
router.get('/me/invitation', requireAuth, async (req, res) => {
  try {
    const code = await ensureInviteCode(query, req.user.id);
    if (!code) return res.status(404).json({ error: 'Utilisateur introuvable.' });
    const { rows } = await query(
      `SELECT COUNT(*) AS invited FROM users WHERE invited_by = $1 AND email_verified = TRUE`,
      [req.user.id]
    );
    res.json({ url: inviteUrl(code), invitedCount: Number(rows[0].invited) });
  } catch (err) {
    req.log.error({ err }, 'GET /users/me/invitation');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// ─── GET /api/users/search?q=pseudo ──────────────────────────────────────────

// Caractères spéciaux de LIKE (#236) : « % » ou « _ » saisis sont cherchés
// tels quels au lieu de servir de jokers.
function escapeLike(text) {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

router.get('/search', requireAuth, async (req, res) => {
  const q = (req.query.q || '').trim();
  if (q.length < 2) {
    return res.status(422).json({ error: 'Recherche trop courte (2 caractères min).' });
  }

  try {
    const { rows } = await query(
      `SELECT u.id, u.username, u.avatar,
              -- Comparaison entre joueurs : résultats établis par le serveur (#279).
              stats.online_wins AS wins,
              stats.online_plays AS plays,
              f.status AS friendship_status,
              f.requester_id AS friendship_requester
       -- Les 20 joueurs retenus d'abord : les statistiques ne sont calculées
       -- que pour eux (#236).
       FROM (
         SELECT id, username, avatar FROM users
         WHERE id <> $1
           AND email_verified = TRUE
           AND username ILIKE $2 ESCAPE '\\'
         ORDER BY username
         LIMIT 20
       ) u
       ${STATS_JOIN}
       LEFT JOIN friendships f ON (
         (f.requester_id = $1 AND f.addressee_id = u.id) OR
         (f.addressee_id = $1 AND f.requester_id = u.id)
       )
       ORDER BY u.username`,
      [req.user.id, `%${escapeLike(q)}%`]
    );
    res.json(rows.map(u => ({
      id: u.id,
      username: u.username,
      avatar: u.avatar || null,
      wins: Number(u.wins),
      plays: Number(u.plays),
      friendshipStatus: u.friendship_status || null,
      friendshipRequester: u.friendship_requester || null,
    })));
  } catch (err) {
    req.log.error({ err }, 'GET /users/search');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// ─── GET /api/users/history ───────────────────────────────────────────────────

router.get('/history', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT g.id, g.mode, g.variant, g.player_count, g.target_score,
              g.created_at AS date, g.ended_at,
              gp_me.score AS my_score, gp_me.won,
              (
                SELECT STRING_AGG(
                  COALESCE(u2.username, gp2.guest_name), ', '
                  ORDER BY gp2.seat
                )
                FROM game_players gp2
                LEFT JOIN users u2 ON u2.id = gp2.user_id
                -- Null-safe : un siège invité a user_id NULL (#226).
                WHERE gp2.game_id = g.id AND gp2.user_id IS DISTINCT FROM $1
              ) AS opponents
       FROM games g
       JOIN game_players gp_me ON gp_me.game_id = g.id AND gp_me.user_id = $1
       WHERE g.ended_at IS NOT NULL
       ORDER BY g.ended_at DESC
       LIMIT 50`,
      [req.user.id]
    );
    res.json(rows);
  } catch (err) {
    req.log.error({ err }, 'GET /users/history');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// ─── GET /api/users/:id/achievements ─────────────────────────────────────────
// Badges PUBLICS débloqués par un joueur (#217), limités à ceux établis par le
// serveur (#279). Auth requise (comme la recherche) ; pas de donnée privée. Compte
// non vérifié → 404. Route à deux segments, distincte de `/:id` ci-dessous.

router.get('/:id/achievements', requireAuth, async (req, res) => {
  const { id } = req.params;
  if (!isUuid(id)) return res.status(404).json({ error: 'Joueur introuvable.' });
  try {
    const { rows } = await query(
      `SELECT 1 FROM users WHERE id = $1 AND email_verified = TRUE`, [id]);
    if (!rows.length) return res.status(404).json({ error: 'Joueur introuvable.' });
    res.json({ achievements: await listAchievements(query, id, { verifiedOnly: true }) });
  } catch (err) {
    req.log.error({ err }, 'GET /users/:id/achievements');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// ─── GET /api/users/:id ───────────────────────────────────────────────────────
// Profil PUBLIC d'un joueur (#85) : Elo par variante, parties en ligne, parties
// locales à part (#279), badges vérifiés (#217). Aucune donnée privée. Auth
// requise comme le reste des routes sociales :
// pas de scraping anonyme. `:id` doit être un UUID — sinon 404.

router.get('/:id', requireAuth, async (req, res) => {
  const { id } = req.params;
  if (!isUuid(id)) {
    return res.status(404).json({ error: 'Joueur introuvable.' });
  }
  try {
    const { rows } = await query(
      `SELECT u.id, u.username, u.avatar,
              u.rating_classic, u.rating_mondoubleau,
              ${STATS_COLUMNS}
       FROM users u
       ${STATS_JOIN}
       WHERE u.id = $1 AND u.email_verified = TRUE`,
      [id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Joueur introuvable.' });
    const u = rows[0];
    res.json({
      id: u.id,
      username: u.username,
      avatar: u.avatar || null,
      stats: formatStats(u),
      ratings: {
        classic: Number(u.rating_classic),
        mondoubleau: Number(u.rating_mondoubleau),
      },
      achievements: await listAchievements(query, u.id, { verifiedOnly: true }), // badges publics (#85, #217, #279)
    });
  } catch (err) {
    req.log.error({ err }, 'GET /users/:id');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// ─── POST /api/users/me/password ──────────────────────────────────────────────
// Changement de mot de passe par un utilisateur connecté (#108) : exige le mot
// de passe actuel, applique la politique, et refuse un nouveau identique.

router.post('/me/password', changePasswordLimiter, requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword) {
    return res.status(422).json({ error: 'Mot de passe actuel et nouveau requis.' });
  }
  const pwdError = validatePassword(newPassword);
  if (pwdError) return res.status(422).json({ error: pwdError });
  if (newPassword === currentPassword) {
    return res.status(422).json({ error: 'Le nouveau mot de passe doit être différent de l’actuel.' });
  }

  try {
    const { rows } = await query(
      `SELECT password_hash FROM users WHERE id = $1`,
      [req.user.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Utilisateur introuvable.' });

    if (!rows[0].password_hash) {
      return res.status(403).json({
        error: 'Votre compte n’a pas encore de mot de passe : créez-en un avec « Mot de passe oublié » sur la page de connexion.',
      });
    }
    const match = await bcrypt.compare(currentPassword, rows[0].password_hash);
    if (!match) return res.status(403).json({ error: 'Mot de passe actuel incorrect.' });

    const passwordHash = await bcrypt.hash(newPassword, config.auth.bcryptRounds);
    // token_version + 1 révoque tous les JWT émis avant (#117) — y compris
    // celui de cette session : on en réémet un frais dans la réponse pour ne
    // pas déconnecter l'utilisateur qui vient de changer son mot de passe.
    const { rows: upd } = await query(
      `UPDATE users SET password_hash = $1, token_version = token_version + 1,
              updated_at = NOW()
       WHERE id = $2
       RETURNING username, token_version`,
      [passwordHash, req.user.id]
    );
    const fresh = signToken({
      id: req.user.id,
      username: upd[0].username,
      token_version: upd[0].token_version,
    });
    res.json({ message: 'Mot de passe modifié.', token: fresh });
  } catch (err) {
    req.log.error({ err }, 'POST /users/me/password');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// ─── DELETE /api/users/me ─────────────────────────────────────────────────────
// Suppression du compte (RGPD art. 17, #238) : exige le mot de passe courant et
// prend effet immédiatement. Le joueur sort d'abord du temps réel (file, défis,
// forfait de la partie en cours). En base, le trigger de la migration 008
// anonymise ses sièges ; amitiés et badges suivent par CASCADE. Le JWT devient
// inutilisable : checkTokenVersion ne trouve plus le compte.

// Un compte sans mot de passe (créé avec Google, Facebook ou Apple) confirme
// en recopiant son pseudo.
router.delete('/me', deleteAccountLimiter, requireAuth, async (req, res) => {
  const { currentPassword, confirmUsername } = req.body || {};

  try {
    const { rows } = await query(
      `SELECT username, password_hash FROM users WHERE id = $1`,
      [req.user.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Utilisateur introuvable.' });

    if (rows[0].password_hash) {
      if (typeof currentPassword !== 'string' || !currentPassword) {
        return res.status(422).json({ error: 'Mot de passe actuel requis.' });
      }
      const match = await bcrypt.compare(currentPassword, rows[0].password_hash);
      if (!match) return res.status(403).json({ error: 'Mot de passe actuel incorrect.' });
    } else if (confirmUsername !== rows[0].username) {
      return res.status(422).json({ error: 'Recopiez votre pseudo pour confirmer.' });
    }

    await accountRemoval.removeAccount(req.user.id, () =>
      query(`DELETE FROM users WHERE id = $1`, [req.user.id]));
    res.json({ message: 'Compte supprimé.' });
  } catch (err) {
    req.log.error({ err }, 'DELETE /users/me');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// ─── Avatar (#87) ─────────────────────────────────────────────────────────────
// Stocké en data URL (base64) : image petite et carrée redimensionnée côté
// client. Validation stricte du format et de la taille (le ré-encodage canvas
// côté client retire aussi l'EXIF).

const AVATAR_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const AVATAR_MAX = 60_000; // ~44 Ko binaire, sous la limite JSON globale (64 Ko)

router.post('/me/avatar', requireAuth, async (req, res) => {
  const { avatar } = req.body || {};
  if (typeof avatar !== 'string' || !AVATAR_RE.test(avatar)) {
    return res.status(422).json({ error: 'Image invalide (png, jpeg ou webp attendu).' });
  }
  if (avatar.length > AVATAR_MAX) {
    return res.status(413).json({ error: 'Image trop lourde (réduisez sa taille).' });
  }
  try {
    await query(`UPDATE users SET avatar = $1, updated_at = NOW() WHERE id = $2`,
      [avatar, req.user.id]);
    res.json({ avatar });
  } catch (err) {
    req.log.error({ err }, 'POST /users/me/avatar');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

router.delete('/me/avatar', requireAuth, async (req, res) => {
  try {
    await query(`UPDATE users SET avatar = NULL, updated_at = NOW() WHERE id = $1`,
      [req.user.id]);
    res.json({ avatar: null });
  } catch (err) {
    req.log.error({ err }, 'DELETE /users/me/avatar');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

module.exports = router;
