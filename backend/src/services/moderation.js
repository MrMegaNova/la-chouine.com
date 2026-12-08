'use strict';

// ─── Signalements et sanctions (#360) ─────────────────────────────────────────
// Un joueur signale l'adversaire de sa partie en cours (ou juste terminée) : le
// serveur établit la cible et la partie à partir du chat temps réel, jamais à
// partir de ce qu'envoie le client. L'administrateur analyse le signalement et
// décide :
//   - warning  : avertissement, montré au joueur à sa prochaine visite ;
//   - mute     : chat coupé (24 h, 7 j, 30 j ou définitif) ;
//   - suspend  : plus de jeu en ligne (file, tournois, défis) pour la durée ;
//                le joueur garde son compte et peut jouer contre l'ordinateur ;
//   - dismiss  : classé sans suite.

const { query: defaultQuery, withTransaction } = require('../db');

const REASONS = {
  insultes: 'Insultes ou propos grossiers',
  harcelement: 'Harcèlement, menaces',
  triche: 'Triche ou anti-jeu',
  abandon: 'Abandon ou laisse filer le temps',
  autre: 'Autre',
};
const ACTIONS = ['warning', 'mute', 'suspend', 'dismiss'];
const DURATIONS = { '24h': 24 * 3600e3, '7d': 7 * 24 * 3600e3, '30d': 30 * 24 * 3600e3, permanent: null };
const COMMENT_MAX = 500;
const REPORTS_PER_DAY = 10;

class ModerationError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const ms = (d) => (d ? new Date(d).getTime() : null);

/**
 * Sanctions en cours d'un joueur.
 * @returns {Promise<{ suspended: boolean, suspendedUntil: number|null, muted: boolean, mutedUntil: number|null }>}
 *   `…Until` null avec le drapeau levé : définitif.
 */
async function activeSanctions(userId, query = defaultQuery) {
  const { rows } = await query(`
    SELECT kind, ends_at FROM sanctions
    WHERE user_id = $1 AND kind IN ('mute', 'suspend') AND revoked_at IS NULL
      AND (ends_at IS NULL OR ends_at > NOW())`, [userId]);
  const of = (kind) => {
    const list = rows.filter(r => r.kind === kind);
    if (!list.length) return { on: false, until: null };
    if (list.some(r => r.ends_at === null)) return { on: true, until: null };
    return { on: true, until: Math.max(...list.map(r => ms(r.ends_at))) };
  };
  const s = of('suspend');
  const m = of('mute');
  return { suspended: s.on, suspendedUntil: s.until, muted: m.on, mutedUntil: m.until };
}

/** Texte d'une échéance, heure de Paris : « jusqu'au 15/12/2026 à 10:00 » ou « définitivement ». */
function untilText(until) {
  if (until === null) return 'définitivement';
  const d = new Date(until);
  const date = d.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' });
  const time = d.toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' });
  return `jusqu’au ${date} à ${time}`;
}

/** Message d'erreur si le joueur est suspendu, sinon null. */
async function suspensionMessage(userId, query = defaultQuery) {
  const s = await activeSanctions(userId, query);
  if (!s.suspended) return null;
  return `Votre compte est suspendu du jeu en ligne ${untilText(s.suspendedUntil)}. Vous pouvez jouer contre l’ordinateur.`;
}

/**
 * Enregistre un signalement. `peer` vient du chat temps réel (chatStore.peerOf).
 * @returns {Promise<{ id: string }>}
 */
async function createReport({ reporterId, peer, reason, comment }, query = defaultQuery) {
  if (!peer) throw new ModerationError(409, 'Aucune partie récente à signaler.');
  if (!Object.hasOwn(REASONS, reason)) throw new ModerationError(400, 'Motif invalide.');
  const text = typeof comment === 'string' ? comment.trim().slice(0, COMMENT_MAX) : '';
  const recent = await query(
    `SELECT COUNT(*)::int AS n FROM reports WHERE reporter_id = $1 AND created_at > NOW() - INTERVAL '1 day'`,
    [reporterId]);
  if (recent.rows[0].n >= REPORTS_PER_DAY) {
    throw new ModerationError(429, 'Trop de signalements aujourd’hui. Réessayez demain.');
  }
  const { rows } = await query(`
    INSERT INTO reports (reporter_id, reported_id, session_id, reason, comment)
    VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (reporter_id, session_id) DO NOTHING
    RETURNING id`, [reporterId, peer.peerId, peer.sessionId, reason, text || null]);
  if (!rows.length) throw new ModerationError(409, 'Vous avez déjà signalé cette partie.');
  return { id: String(rows[0].id) };
}

const userRef = (id, name) => (id ? { id, username: name ?? 'Ancien joueur' } : null);

/** Liste des signalements, ouverts ou traités, les plus récents d'abord. */
async function listReports(status = 'open', query = defaultQuery) {
  const { rows } = await query(`
    SELECT r.id, r.reason, r.comment, r.status, r.decision, r.created_at, r.decided_at,
           r.reported_id, ud.username AS reported_name, r.reporter_id, ur.username AS reporter_name
    FROM reports r
    JOIN users ud ON ud.id = r.reported_id
    LEFT JOIN users ur ON ur.id = r.reporter_id
    WHERE r.status = $1
    ORDER BY ${status === 'open' ? 'r.created_at ASC' : 'r.decided_at DESC'}
    LIMIT 100`, [status]);
  const counts = await query(`SELECT status, COUNT(*)::int AS n FROM reports GROUP BY status`);
  const n = (s) => counts.rows.find(c => c.status === s)?.n ?? 0;
  return {
    counts: { open: n('open'), closed: n('closed') },
    reports: rows.map(r => ({
      id: String(r.id),
      reason: r.reason,
      comment: r.comment,
      status: r.status,
      decision: r.decision,
      createdAt: r.created_at,
      decidedAt: r.decided_at,
      reported: userRef(r.reported_id, r.reported_name),
      reporter: userRef(r.reporter_id, r.reporter_name),
    })),
  };
}

/** Comportement d'un joueur : parties en ligne, abandons, temps écoulés, chat, signalements, sanctions. */
async function playerRecord(userId, query = defaultQuery) {
  const games = await query(`
    SELECT COUNT(*)::int AS online,
           COUNT(*) FILTER (WHERE g.end_reason = 'abandon' AND gp.won IS FALSE)::int AS abandons,
           COUNT(*) FILTER (WHERE g.end_reason = 'timeout' AND gp.won IS FALSE)::int AS timeouts
    FROM game_players gp JOIN games g ON g.id = gp.game_id
    WHERE gp.user_id = $1 AND g.mode = 'online'`, [userId]);
  const chat = await query(`
    SELECT COUNT(*) FILTER (WHERE refused IS NOT NULL)::int AS refused, COUNT(*)::int AS total
    FROM chat_messages WHERE sender_id = $1`, [userId]);
  const reports = await query(`SELECT COUNT(*)::int AS n FROM reports WHERE reported_id = $1`, [userId]);
  const sanctions = await sanctionsOf(userId, query);
  const g = games.rows[0];
  return {
    onlineGames: g.online,
    abandons: g.abandons,
    timeouts: g.timeouts,
    chatMessages: chat.rows[0].total,
    refusedMessages: chat.rows[0].refused,
    reportsReceived: reports.rows[0].n,
    sanctions,
  };
}

/** Historique des sanctions d'un joueur, les plus récentes d'abord. */
async function sanctionsOf(userId, query = defaultQuery) {
  const { rows } = await query(`
    SELECT id, kind, ends_at, message, report_id, created_at, revoked_at
    FROM sanctions WHERE user_id = $1 ORDER BY created_at DESC, id DESC`, [userId]);
  return rows.map(r => ({
    id: String(r.id),
    kind: r.kind,
    endsAt: r.ends_at,
    message: r.message,
    reportId: r.report_id === null ? null : String(r.report_id),
    createdAt: r.created_at,
    revokedAt: r.revoked_at,
    active: r.kind !== 'warning' && r.revoked_at === null && (r.ends_at === null || ms(r.ends_at) > Date.now()),
  }));
}

/** Fiche d'analyse d'un signalement : partie, conversation complète, comportement du joueur. */
async function reportDetail(id, query = defaultQuery) {
  const { rows } = await query(`
    SELECT r.*, ud.username AS reported_name, ur.username AS reporter_name, uj.username AS decided_by_name
    FROM reports r
    JOIN users ud ON ud.id = r.reported_id
    LEFT JOIN users ur ON ur.id = r.reporter_id
    LEFT JOIN users uj ON uj.id = r.decided_by
    WHERE r.id = $1`, [id]);
  if (!rows.length) return null;
  const r = rows[0];

  const game = await query(`
    SELECT g.id, g.variant, g.created_at, g.ended_at, g.end_reason, g.tournament_id,
           BOOL_OR(gp.rating_before IS NOT NULL) AS rated,
           json_agg(json_build_object('userId', gp.user_id, 'username', COALESCE(u.username, gp.guest_name),
                                      'score', gp.score, 'won', gp.won) ORDER BY gp.seat) AS players
    FROM games g JOIN game_players gp ON gp.game_id = g.id LEFT JOIN users u ON u.id = gp.user_id
    WHERE g.session_id = $1
    GROUP BY g.id LIMIT 1`, [r.session_id]);

  const messages = await query(`
    SELECT m.id, m.sender_id, u.username, m.body, m.refused, m.created_at
    FROM chat_messages m LEFT JOIN users u ON u.id = m.sender_id
    WHERE m.session_id = $1 ORDER BY m.created_at, m.id`, [r.session_id]);

  const others = await query(`
    SELECT r2.id, r2.reason, r2.status, r2.decision, r2.created_at, u.username AS reporter_name
    FROM reports r2 LEFT JOIN users u ON u.id = r2.reporter_id
    WHERE r2.reported_id = $1 AND r2.id <> $2 ORDER BY r2.created_at DESC LIMIT 20`, [r.reported_id, id]);

  const g = game.rows[0];
  return {
    id: String(r.id),
    reason: r.reason,
    comment: r.comment,
    status: r.status,
    decision: r.decision,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
    decidedBy: r.decided_by_name ?? null,
    reported: userRef(r.reported_id, r.reported_name),
    reporter: userRef(r.reporter_id, r.reporter_name),
    // Partie pas encore terminée (signalement en cours de partie) : null.
    game: g ? {
      id: g.id,
      variant: g.variant,
      rated: g.rated,
      tournament: g.tournament_id !== null,
      startedAt: g.created_at,
      endedAt: g.ended_at,
      endReason: g.end_reason,
      players: g.players,
    } : null,
    messages: messages.rows.map(m => ({
      id: String(m.id),
      senderId: m.sender_id,
      username: m.username ?? 'Ancien joueur',
      text: m.body,
      refused: m.refused,
      at: m.created_at,
    })),
    record: await playerRecord(r.reported_id, query),
    otherReports: others.rows.map(o => ({
      id: String(o.id), reason: o.reason, status: o.status, decision: o.decision,
      createdAt: o.created_at, reporter: o.reporter_name ?? null,
    })),
  };
}

/**
 * Décision sur un signalement ouvert : crée la sanction éventuelle et clôt le
 * signalement, ensemble.
 * @returns {Promise<{ userId: string, sanction: object|null }>}
 */
async function decide(id, { action, duration, message, adminId }) {
  if (!ACTIONS.includes(action)) throw new ModerationError(400, 'Décision invalide.');
  const timed = action === 'mute' || action === 'suspend';
  if (timed && !Object.hasOwn(DURATIONS, duration)) throw new ModerationError(400, 'Durée invalide.');
  const note = typeof message === 'string' ? message.trim().slice(0, COMMENT_MAX) : '';

  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `UPDATE reports SET status = 'closed', decision = $2, decided_by = $3, decided_at = NOW()
       WHERE id = $1 AND status = 'open' RETURNING reported_id`, [id, action, adminId]);
    if (!rows.length) throw new ModerationError(409, 'Signalement introuvable ou déjà traité.');
    const userId = rows[0].reported_id;
    if (action === 'dismiss') return { userId, sanction: null };
    const span = timed ? DURATIONS[duration] : null;
    const ins = await client.query(`
      INSERT INTO sanctions (user_id, kind, ends_at, message, report_id, created_by)
      VALUES ($1, $2, CASE WHEN $3::bigint IS NULL THEN NULL ELSE NOW() + make_interval(secs => $3::bigint / 1000) END,
              $4, $5, $6)
      RETURNING id, kind, ends_at`, [userId, action, span, note || null, id, adminId]);
    const s = ins.rows[0];
    return { userId, sanction: { id: String(s.id), kind: s.kind, endsAt: s.ends_at } };
  });
}

/** Toutes les sanctions en cours (chat coupé, suspension), les plus proches de leur fin d'abord. */
async function activeSanctionList(query = defaultQuery) {
  const { rows } = await query(`
    SELECT s.id, s.kind, s.ends_at, s.message, s.created_at, s.user_id, u.username
    FROM sanctions s JOIN users u ON u.id = s.user_id
    WHERE s.kind IN ('mute', 'suspend') AND s.revoked_at IS NULL AND (s.ends_at IS NULL OR s.ends_at > NOW())
    ORDER BY s.ends_at ASC NULLS LAST, s.created_at`);
  return rows.map(r => ({
    id: String(r.id), kind: r.kind, endsAt: r.ends_at, message: r.message, createdAt: r.created_at,
    user: { id: r.user_id, username: r.username },
  }));
}

/** Lève une sanction en cours. @returns {Promise<string|null>} le joueur concerné */
async function revokeSanction(id, query = defaultQuery) {
  const { rows } = await query(
    `UPDATE sanctions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL RETURNING user_id`, [id]);
  return rows[0]?.user_id ?? null;
}

/**
 * Ce que le joueur doit savoir : sanctions en cours et notifications non lues
 * (avertissement, chat coupé, suspension), pour GET /api/users/me.
 */
async function moderationFor(userId, query = defaultQuery) {
  const active = await activeSanctions(userId, query);
  const { rows } = await query(`
    SELECT id, kind, ends_at, message, created_at FROM sanctions
    WHERE user_id = $1 AND seen_at IS NULL AND revoked_at IS NULL
      AND (ends_at IS NULL OR ends_at > NOW())
    ORDER BY created_at`, [userId]);
  return {
    ...active,
    notices: rows.map(r => ({ id: String(r.id), kind: r.kind, endsAt: r.ends_at, message: r.message, createdAt: r.created_at })),
  };
}

/** Le joueur a lu la notification d'une de ses sanctions. */
async function markSeen(userId, sanctionId, query = defaultQuery) {
  const { rowCount } = await query(
    `UPDATE sanctions SET seen_at = NOW() WHERE id = $1 AND user_id = $2 AND seen_at IS NULL`, [sanctionId, userId]);
  return rowCount > 0;
}

module.exports = {
  REASONS, ACTIONS, DURATIONS, ModerationError,
  activeSanctions, suspensionMessage, untilText, createReport, listReports, reportDetail,
  playerRecord, sanctionsOf, activeSanctionList, decide, revokeSanction, moderationFor, markSeen,
};
