'use strict';

// Enregistre une partie PvP **terminée et arbitrée par le serveur**, et met à
// jour l'Elo des deux joueurs (par variante) dans une transaction. C'est le
// pendant *autoritatif* de la branche online de routes/games.js : ici le
// résultat ne provient pas du client mais de la GameSession serveur.

const { withTransaction } = require('../db');
const { computePairUpdate } = require('./elo');
const { evaluateAchievements, awardFact } = require('./achievements');
const tournaments = require('./tournaments');

function ratingColumn(variant) {
  return variant === 'mondoubleau' ? 'rating_mondoubleau' : 'rating_classic';
}

const DELETED_PLAYER_NAME = 'Ancien joueur';

// Fins de partie enregistrées (#346), voir la migration 015.
const END_REASONS = new Set(['normal', 'abandon', 'timeout']);

/**
 * @param {object} outcome  Issu de GameSession.getMatchOutcome() (+ sessionId)
 *   { variant, target, players: [{ userId, seat, score, won }, ...] }
 * @returns {Promise<{ gameId, ratings }|null>}
 */
async function recordMatch(outcome) {
  const variant = outcome.variant === 'mondoubleau' ? 'mondoubleau' : 'classic';
  const rated = (outcome.players || []).filter(p => p.userId);
  if (rated.length !== 2) return null; // v1 : seules les parties 1v1 sont classées

  const col = ratingColumn(variant);
  const [a, b] = rated;

  return withTransaction(async (client) => {
    const { rows } = await client.query(
      // Début réel du match (#311), mesuré par le serveur ; à défaut (session
      // d'avant #311, valeur aberrante), durée nulle.
      `INSERT INTO games (mode, variant, player_count, target_score, created_at, ended_at, end_reason, tournament_id, session_id)
       VALUES ('online', $1, 2, $2,
               CASE WHEN $3::bigint IS NOT NULL
                         AND to_timestamp($3::bigint / 1000.0) BETWEEN NOW() - INTERVAL '1 day' AND NOW()
                    THEN to_timestamp($3::bigint / 1000.0) ELSE NOW() END,
               NOW(), $4,
               (SELECT id FROM tournaments WHERE id = $5::uuid),
               $6)
       RETURNING id`,
      [variant, outcome.target || 3, Number.isFinite(outcome.startedAt) ? Math.round(outcome.startedAt) : null,
        END_REASONS.has(outcome.endReason) ? outcome.endReason : 'normal', outcome.tournamentId || null,
        outcome.sessionId || null] // signalements (#360)
    );
    const gameId = rows[0].id;

    const ids = [a.userId, b.userId];
    const cur = await client.query(
      `SELECT id, ${col} AS rating FROM users WHERE id = ANY($1::uuid[]) FOR UPDATE`,
      [ids]
    );
    const before = new Map(cur.rows.map(r => [r.id, r.rating]));

    // Pas d'Elo si un compte a disparu, ni pour une partie AMICALE (#47) —
    // la partie est enregistrée dans tous les cas (rating_before/after NULL).
    const canRate = before.has(a.userId) && before.has(b.userId) && outcome.rated !== false;
    const updated = canRate
      ? computePairUpdate(before.get(a.userId), before.get(b.userId), a.won === true)
      : null;
    const nextRating = (userId) =>
      updated ? (userId === a.userId ? updated.a : updated.b) : null;

    const ratings = [];
    for (const pl of rated) {
      const rb = before.has(pl.userId) ? before.get(pl.userId) : null;
      const ra = nextRating(pl.userId);
      // Compte supprimé entre-temps (#238) : même libellé que le trigger de la
      // migration 008, sinon la clé étrangère annule tout le match.
      const exists = before.has(pl.userId);
      await client.query(
        `INSERT INTO game_players (game_id, user_id, guest_name, seat, score, won, rating_before, rating_after)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [gameId, exists ? pl.userId : null, exists ? null : DELETED_PLAYER_NAME,
          pl.seat, pl.score, pl.won, rb, ra]
      );
      if (updated) {
        await client.query(`UPDATE users SET ${col} = $1 WHERE id = $2`, [ra, pl.userId]);
        ratings.push({ userId: pl.userId, before: rb, after: ra });
      }
    }

    // Badges (#217) : évalués après l'enregistrement + l'Elo, dans la même
    // transaction (stats à jour). Côté serveur uniquement, idempotent.
    const isRanked = outcome.rated !== false;
    for (const pl of rated) {
      if (!before.has(pl.userId)) continue; // compte supprimé : plus de badges
      await evaluateAchievements(client, pl.userId);

      // Faits de jeu (événementiels) — uniquement en partie classée.
      if (!isRanked) continue;
      const opponent = rated.find(o => o.userId !== pl.userId);
      // Partie blanche : on gagne sans laisser l'adversaire remporter une manche.
      if (pl.won === true && opponent && Number(opponent.score) === 0) {
        await awardFact(client, pl.userId, 'partie-blanche');
      }
      // Chouine réalisée pendant le match.
      if (pl.facts && pl.facts.chouine) {
        await awardFact(client, pl.userId, 'chouine-faite');
      }
    }

    // Points de tournoi (#345) : même transaction que le match. Un tournoi
    // supprimé entre-temps ne reçoit rien (tournament_id NULL).
    const tournament = await client.query(`SELECT tournament_id FROM games WHERE id = $1`, [gameId]);
    const tournamentId = tournament.rows[0].tournament_id;
    if (tournamentId) {
      const present = rated.filter(pl => before.has(pl.userId));
      await tournaments.recordResult(client, tournamentId, present
        .map(pl => ({ userId: pl.userId, won: pl.won === true, chouine: !!(pl.facts && pl.facts.chouine) })));
      // Badge de participation : à la première partie jouée, pas à l'inscription.
      for (const pl of present) await awardFact(client, pl.userId, 'participant-tournoi');
    }

    return { gameId, ratings: updated ? ratings : null };
  });
}

/** Lit l'Elo d'un joueur pour une variante (défaut 1500 si introuvable). */
async function getRating(query, userId, variant) {
  const col = ratingColumn(variant);
  const { rows } = await query(`SELECT ${col} AS rating FROM users WHERE id = $1`, [userId]);
  return rows.length ? Number(rows[0].rating) : 1500;
}

module.exports = { recordMatch, getRating, ratingColumn };
