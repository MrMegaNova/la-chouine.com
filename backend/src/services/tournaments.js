'use strict';

// Tournois en ligne, format « arène » (#345).
//
// Pendant la durée du tournoi, chaque inscrit entre dans la file du tournoi et
// enchaîne les parties classées (Elo de la variante) ; chaque partie rapporte
// des points de tournoi. Le statut « en cours » se déduit de l'heure : rien à
// faire au démarrage. La clôture (badge du vainqueur, tournoi suivant) et le
// rappel par email sont réclamés par un UPDATE conditionnel : avec plusieurs
// instances, une seule les traite.

const config = require('../config');
const { query } = require('../db');
const { awardFact } = require('./achievements');

const VARIANTS = ['classic', 'mondoubleau'];
const MIN_DURATION = 15;
const MAX_DURATION = 300;
// Rappel envoyé aux inscrits avant le début.
const REMINDER_BEFORE_MS = 60 * 60 * 1000;
// Après la fin, la clôture attend la fin des parties en cours, au plus ce délai.
const CLOSE_GRACE_MS = 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// ─── Barème (pur) ─────────────────────────────────────────────────────────────

// Victoire 2, défaite 0, +1 pour une chouine réalisée pendant la partie.
const POINTS = { win: 2, loss: 0, chouine: 1 };

function pointsFor({ won, chouine }) {
  return (won ? POINTS.win : POINTS.loss) + (chouine ? POINTS.chouine : 0);
}

/**
 * Ordre du classement : points, puis victoires, puis moins de parties jouées
 * (meilleure moyenne), puis chouines, puis pseudo.
 */
function compareStanding(a, b) {
  return (b.points - a.points)
    || (b.wins - a.wins)
    || (a.games - b.games)
    || (b.chouines - a.chouines)
    || String(a.username).localeCompare(String(b.username), 'fr');
}

const endsAtOf = (t) => new Date(new Date(t.startsAt).getTime() + t.durationMin * 60_000);

/** upcoming | running | closing (fini, parties en cours) | finished | cancelled. */
function phaseOf(t, now = Date.now()) {
  if (t.status === 'cancelled') return 'cancelled';
  if (t.status === 'finished') return 'finished';
  const start = new Date(t.startsAt).getTime();
  if (now < start) return 'upcoming';
  if (now < endsAtOf(t).getTime()) return 'running';
  return 'closing';
}

/** Début du tournoi hebdomadaire suivant : une semaine plus tard, dans le futur. */
function nextWeeklyStart(startsAt, now = Date.now()) {
  let next = new Date(startsAt).getTime() + WEEK_MS;
  while (next <= now) next += WEEK_MS;
  return new Date(next);
}

/**
 * Valide un tournoi saisi dans l'administration.
 * @returns {{ value } | { error }}
 */
function validateInput(body, now = Date.now()) {
  const b = body && typeof body === 'object' ? body : {};
  const title = typeof b.title === 'string' ? b.title.trim().replace(/\s+/g, ' ') : '';
  if (title.length < 3 || title.length > 80) return { error: 'Le titre doit faire entre 3 et 80 caractères.' };
  if (!VARIANTS.includes(b.variant)) return { error: 'Variante inconnue.' };
  const startsAt = typeof b.startsAt === 'string' ? new Date(b.startsAt) : null;
  if (!startsAt || Number.isNaN(startsAt.getTime())) return { error: 'Date de début invalide.' };
  if (startsAt.getTime() <= now) return { error: 'Le tournoi doit commencer dans le futur.' };
  const durationMin = Number(b.durationMin);
  if (!Number.isInteger(durationMin) || durationMin < MIN_DURATION || durationMin > MAX_DURATION) {
    return { error: `La durée doit être comprise entre ${MIN_DURATION} et ${MAX_DURATION} minutes.` };
  }
  return { value: { title, variant: b.variant, startsAt, durationMin, weekly: b.weekly === true } };
}

// ─── Lecture ──────────────────────────────────────────────────────────────────

const COLUMNS = `t.id, t.title, t.variant, t.starts_at, t.duration_min, t.weekly, t.status, t.finished_at,
  (SELECT COUNT(*)::int FROM tournament_players tp WHERE tp.tournament_id = t.id) AS players`;

function toTournament(r, now = Date.now()) {
  const t = {
    id: r.id,
    title: r.title,
    variant: r.variant,
    startsAt: r.starts_at,
    durationMin: r.duration_min,
    weekly: r.weekly,
    status: r.status,
    players: r.players,
  };
  t.endsAt = endsAtOf(t).toISOString();
  t.phase = phaseOf(t, now);
  return t;
}

async function standingsOf(id, q = query) {
  const { rows } = await q(`
    SELECT tp.user_id, u.username, u.avatar, tp.points, tp.games, tp.wins, tp.chouines
    FROM tournament_players tp JOIN users u ON u.id = tp.user_id
    WHERE tp.tournament_id = $1`, [id]);
  return rows
    .map(r => ({ userId: r.user_id, username: r.username, avatar: r.avatar, points: r.points, games: r.games, wins: r.wins, chouines: r.chouines }))
    .sort(compareStanding)
    .map((s, i) => ({ rank: i + 1, ...s }));
}

/**
 * Tournois à venir et en cours (non clos), et les derniers terminés avec leur
 * podium. `userId` : marque ceux où ce joueur est inscrit.
 */
async function list({ userId = null, now = Date.now() } = {}) {
  const open = await query(`
    SELECT ${COLUMNS}, EXISTS (SELECT 1 FROM tournament_players tp WHERE tp.tournament_id = t.id AND tp.user_id = $1) AS registered
    FROM tournaments t WHERE t.status = 'scheduled'
    ORDER BY t.starts_at LIMIT 20`, [userId]);
  const past = await query(`
    SELECT ${COLUMNS}, FALSE AS registered
    FROM tournaments t WHERE t.status = 'finished'
    ORDER BY t.starts_at DESC LIMIT 10`);
  const withPodium = await Promise.all(past.rows.map(async r => ({
    ...toTournament(r, now),
    podium: (await standingsOf(r.id)).slice(0, 3).filter(s => s.games > 0),
  })));
  return {
    open: open.rows.map(r => ({ ...toTournament(r, now), registered: r.registered })),
    past: withPodium,
  };
}

/** Un tournoi avec son classement, ou null. Les tournois annulés restent lisibles. */
async function get(id, { userId = null, now = Date.now() } = {}) {
  const { rows } = await query(`SELECT ${COLUMNS} FROM tournaments t WHERE t.id = $1`, [id]);
  if (!rows.length) return null;
  const standings = await standingsOf(id);
  return {
    ...toTournament(rows[0], now),
    registered: !!userId && standings.some(s => s.userId === userId),
    standings,
  };
}

// ─── Inscription ──────────────────────────────────────────────────────────────

/** Inscrit un joueur à un tournoi non terminé. */
async function register(id, userId, now = Date.now()) {
  const t = await get(id, { now });
  if (!t) return { error: 'Tournoi introuvable.', status: 404 };
  if (t.phase !== 'upcoming' && t.phase !== 'running') return { error: 'Les inscriptions sont closes.', status: 409 };
  await query(
    `INSERT INTO tournament_players (tournament_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [id, userId]);
  return { ok: true };
}

/** Désinscription, seulement avant le début. */
async function unregister(id, userId, now = Date.now()) {
  const t = await get(id, { now });
  if (!t) return { error: 'Tournoi introuvable.', status: 404 };
  if (t.phase !== 'upcoming') return { error: 'Le tournoi a commencé : désinscription impossible.', status: 409 };
  await query(`DELETE FROM tournament_players WHERE tournament_id = $1 AND user_id = $2`, [id, userId]);
  return { ok: true };
}

/**
 * Entrée dans la file d'un tournoi (serveur temps réel) : le tournoi doit être
 * en cours ; le joueur est inscrit au passage s'il ne l'était pas.
 * @returns {Promise<{ tournament } | { error }>}
 */
async function joinable(id, userId, now = Date.now()) {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return { error: 'Tournoi introuvable.' };
  const { rows } = await query(`SELECT ${COLUMNS} FROM tournaments t WHERE t.id = $1`, [id]);
  if (!rows.length) return { error: 'Tournoi introuvable.' };
  const t = toTournament(rows[0], now);
  if (t.phase === 'upcoming') return { error: 'Le tournoi n’a pas encore commencé.' };
  if (t.phase !== 'running') return { error: 'Le tournoi est terminé.' };
  await query(
    `INSERT INTO tournament_players (tournament_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [id, userId]);
  return { tournament: t };
}

/**
 * Points d'une partie de tournoi, dans la transaction qui enregistre le match.
 * Seuls les comptes encore existants marquent des points.
 * @param {Array<{ userId, won, chouine }>} players
 */
async function recordResult(client, tournamentId, players) {
  for (const p of players) {
    await client.query(`
      INSERT INTO tournament_players (tournament_id, user_id, points, games, wins, chouines)
      VALUES ($1, $2, $3, 1, $4, $5)
      ON CONFLICT (tournament_id, user_id) DO UPDATE SET
        points = tournament_players.points + EXCLUDED.points,
        games = tournament_players.games + 1,
        wins = tournament_players.wins + EXCLUDED.wins,
        chouines = tournament_players.chouines + EXCLUDED.chouines`,
    [tournamentId, p.userId, pointsFor(p), p.won ? 1 : 0, p.chouine ? 1 : 0]);
  }
}

// ─── Administration ───────────────────────────────────────────────────────────

async function create(value) {
  const { rows } = await query(`
    INSERT INTO tournaments (title, variant, starts_at, duration_min, weekly)
    VALUES ($1, $2, $3, $4, $5) RETURNING id`,
  [value.title, value.variant, value.startsAt, value.durationMin, value.weekly]);
  return rows[0].id;
}

/** Modifie un tournoi qui n'a pas commencé. */
async function update(id, value, now = Date.now()) {
  const { rowCount } = await query(`
    UPDATE tournaments SET title = $2, variant = $3, starts_at = $4, duration_min = $5, weekly = $6,
           reminder_sent_at = NULL
    WHERE id = $1 AND status = 'scheduled' AND starts_at > to_timestamp($7 / 1000.0)`,
  [id, value.title, value.variant, value.startsAt, value.durationMin, value.weekly, now]);
  return rowCount === 1;
}

/** Annule un tournoi pas encore clos (les parties jouées restent dans l'historique). */
async function cancel(id) {
  const { rowCount } = await query(
    `UPDATE tournaments SET status = 'cancelled' WHERE id = $1 AND status = 'scheduled'`, [id]);
  return rowCount === 1;
}

async function adminList(now = Date.now()) {
  const { rows } = await query(`
    SELECT ${COLUMNS} FROM tournaments t
    ORDER BY (t.status = 'scheduled') DESC,
             CASE WHEN t.status = 'scheduled' THEN t.starts_at END ASC,
             t.starts_at DESC
    LIMIT 50`);
  return rows.map(r => toTournament(r, now));
}

// ─── Tâches périodiques ───────────────────────────────────────────────────────

/**
 * Réclame les tournois dont le rappel est dû et renvoie les destinataires :
 * inscrits à l'email vérifié qui n'ont pas désactivé les rappels.
 */
async function claimReminders(now = Date.now()) {
  const { rows } = await query(`
    UPDATE tournaments SET reminder_sent_at = NOW()
    WHERE status = 'scheduled' AND reminder_sent_at IS NULL
      AND starts_at > to_timestamp($1 / 1000.0)
      AND starts_at <= to_timestamp(($1 + $2) / 1000.0)
    RETURNING id, title, variant, starts_at, duration_min`, [now, REMINDER_BEFORE_MS]);
  const out = [];
  for (const t of rows) {
    const to = await query(`
      SELECT u.email, u.username FROM tournament_players tp JOIN users u ON u.id = tp.user_id
      WHERE tp.tournament_id = $1 AND u.tournament_emails AND u.email_verified AND u.email IS NOT NULL`, [t.id]);
    out.push({ tournament: { id: t.id, title: t.title, variant: t.variant, startsAt: t.starts_at, durationMin: t.duration_min }, recipients: to.rows });
  }
  return out;
}

/**
 * Réclame les tournois publiés pas encore annoncés et met en file une annonce
 * par destinataire : tous les joueurs à l'email vérifié qui n'ont pas désactivé
 * les annonces. Un tournoi déjà commencé n'est plus annoncé. Une seule requête :
 * la réclamation et la mise en file réussissent ou échouent ensemble.
 * @returns {Promise<number>} annonces mises en file
 */
async function queueAnnouncements(now = Date.now()) {
  const { rowCount } = await query(`
    WITH claimed AS (
      UPDATE tournaments SET announced_at = NOW()
      WHERE status = 'scheduled' AND announced_at IS NULL
        AND starts_at > to_timestamp($1 / 1000.0)
      RETURNING id
    )
    INSERT INTO tournament_announcement_outbox (tournament_id, user_id, send_after)
    SELECT c.id, u.id, to_timestamp($1 / 1000.0) FROM claimed c
    CROSS JOIN users u
    WHERE u.tournament_announcements AND u.email_verified AND u.email IS NOT NULL
    -- Un compte supprimé pendant la requête est attendu puis écarté, au lieu de
    -- violer la clé étrangère de la file.
    FOR KEY SHARE OF u
    ON CONFLICT DO NOTHING`, [now]);
  return rowCount;
}

const HOUR_MS = 60 * 60 * 1000;
const ANNOUNCEMENT_MAX_ATTEMPTS = 3;
const ANNOUNCEMENT_RETRY_MS = 15 * 60 * 1000;

/**
 * Prend en charge les annonces à envoyer maintenant, sans dépasser `perHour`
 * sur l'heure glissante, les plus anciennes d'abord. Écarte d'abord celles
 * devenues inutiles : tournoi commencé ou annulé, joueur qui a désactivé les
 * annonces ; et oublie les envois de plus d'un jour.
 */
async function claimAnnouncementBatch({ perHour, now = Date.now() }) {
  await query(`
    DELETE FROM tournament_announcement_outbox o
    USING tournaments t, users u
    WHERE o.tournament_id = t.id AND o.user_id = u.id AND o.sent_at IS NULL
      AND (t.status <> 'scheduled' OR t.starts_at <= to_timestamp($1 / 1000.0)
           OR NOT u.tournament_announcements OR NOT u.email_verified OR u.email IS NULL)`, [now]);
  await query(`DELETE FROM tournament_announcement_outbox WHERE sent_at < to_timestamp($1 / 1000.0)`,
    [now - 24 * HOUR_MS]);

  const { rows: [{ sent }] } = await query(`
    SELECT COUNT(*)::int AS sent FROM tournament_announcement_outbox
    WHERE sent_at > to_timestamp($1 / 1000.0)`, [now - HOUR_MS]);
  const budget = perHour - sent;
  if (budget <= 0) return [];

  const { rows } = await query(`
    WITH picked AS (
      SELECT tournament_id, user_id FROM tournament_announcement_outbox
      WHERE sent_at IS NULL AND send_after <= to_timestamp($1 / 1000.0)
      ORDER BY send_after, tournament_id, user_id
      LIMIT $2
      FOR UPDATE SKIP LOCKED
    )
    UPDATE tournament_announcement_outbox o
    SET sent_at = to_timestamp($1 / 1000.0), attempts = o.attempts + 1
    FROM picked p, tournaments t, users u
    WHERE o.tournament_id = p.tournament_id AND o.user_id = p.user_id
      AND t.id = o.tournament_id AND u.id = o.user_id
    RETURNING o.tournament_id, o.user_id, o.attempts, u.email, u.username,
              t.title, t.variant, t.starts_at, t.duration_min`, [now, budget]);
  return rows.sort((a, b) => a.starts_at - b.starts_at || a.email.localeCompare(b.email));
}

/**
 * Envoie un lot d'annonces. Un échec rend l'annonce à la file un quart d'heure
 * plus tard, jusqu'à trois tentatives.
 */
async function deliverAnnouncementBatch(rows, { send, log, now = Date.now() } = {}) {
  const deliver = send || require('./email').sendTournamentAnnouncement;
  let sent = 0;
  for (const r of rows) {
    const tournament = { id: r.tournament_id, title: r.title, variant: r.variant, startsAt: r.starts_at, durationMin: r.duration_min };
    try {
      await deliver(r.email, r.username, tournament);
      sent += 1;
    } catch (err) {
      if (log) log(err, r.tournament_id);
      if (r.attempts < ANNOUNCEMENT_MAX_ATTEMPTS) {
        await query(`
          UPDATE tournament_announcement_outbox
          SET sent_at = NULL, send_after = to_timestamp($3 / 1000.0)
          WHERE tournament_id = $1 AND user_id = $2`,
        [r.tournament_id, r.user_id, now + ANNOUNCEMENT_RETRY_MS]).catch(err2 => { if (log) log(err2, r.tournament_id); });
      }
    }
  }
  return sent;
}

/** Met en file les nouveaux tournois, puis envoie ce que le quota permet. */
async function sendAnnouncements({ send, log, perHour = config.tournaments.announcementsPerHour, now = Date.now() } = {}) {
  await queueAnnouncements(now);
  return deliverAnnouncementBatch(await claimAnnouncementBatch({ perHour, now }), { send, log, now });
}

/**
 * Clôt les tournois finis : après la fin, dès qu'aucune partie du tournoi n'est
 * en cours (au plus tard une heure après). Badge au vainqueur, tournoi suivant
 * pour un hebdomadaire.
 * @param {object} o
 * @param {Set<string>} o.activeTournamentIds  tournois ayant une partie en cours
 * @returns {Promise<string[]>} tournois clos par cet appel
 */
async function finalizeDue({ activeTournamentIds = new Set(), now = Date.now() } = {}) {
  const { rows } = await query(`
    SELECT id, title, variant, starts_at, duration_min, weekly FROM tournaments
    WHERE status = 'scheduled'
      AND starts_at + duration_min * INTERVAL '1 minute' <= to_timestamp($1 / 1000.0)`, [now]);
  const closed = [];
  for (const r of rows) {
    const t = { startsAt: r.starts_at, durationMin: r.duration_min };
    const overdue = now >= endsAtOf(t).getTime() + CLOSE_GRACE_MS;
    if (activeTournamentIds.has(r.id) && !overdue) continue;
    const claimed = await query(
      `UPDATE tournaments SET status = 'finished', finished_at = NOW() WHERE id = $1 AND status = 'scheduled' RETURNING id`, [r.id]);
    if (!claimed.rowCount) continue; // déjà clos par une autre instance
    closed.push(r.id);

    const [winner] = await standingsOf(r.id);
    if (winner && winner.points > 0) {
      await awardFact({ query: (...a) => query(...a) }, winner.userId, 'vainqueur-tournoi');
    }
    if (r.weekly) {
      await query(`
        INSERT INTO tournaments (title, variant, starts_at, duration_min, weekly)
        VALUES ($1, $2, $3, $4, TRUE)`,
      [r.title, r.variant, nextWeeklyStart(r.starts_at, now), r.duration_min]);
    }
  }
  return closed;
}

/** Le tournoi est-il en cours (ouvert au jeu) ? */
async function isRunning(id, now = Date.now()) {
  const { rows } = await query(`SELECT ${COLUMNS} FROM tournaments t WHERE t.id = $1`, [id]);
  return rows.length > 0 && toTournament(rows[0], now).phase === 'running';
}

/** Envoie les rappels dus ; un échec d'envoi n'empêche pas les suivants. */
async function sendReminders({ send, log } = {}) {
  const email = require('./email');
  const deliver = send || email.sendTournamentReminder;
  let sent = 0;
  for (const { tournament, recipients } of await claimReminders()) {
    for (const r of recipients) {
      try { await deliver(r.email, r.username, tournament); sent += 1; }
      catch (err) { if (log) log(err, tournament.id); }
    }
  }
  return sent;
}

/**
 * Tâche périodique du serveur temps réel : rappels, clôture des tournois finis,
 * annonces des nouveaux tournois (celui qu'une clôture d'hebdomadaire vient de
 * programmer compris). Renvoie les tournois dont la file doit être fermée.
 *
 * Les annonces partent au rythme du quota horaire. Leur envoi n'est pas
 * attendu, pour ne pas retenir le verrou du sweep : chaque annonce est prise
 * en charge avant, donc une seule instance l'envoie.
 */
async function tick({ activeTournamentIds = new Set(), queuedTournamentIds = [], log, sendAnnouncement,
  perHour = config.tournaments.announcementsPerHour } = {}) {
  await sendReminders({ log });
  const closed = await finalizeDue({ activeTournamentIds });
  await queueAnnouncements();
  const batch = await claimAnnouncementBatch({ perHour });
  if (batch.length) {
    deliverAnnouncementBatch(batch, { send: sendAnnouncement, log })
      .catch(err => { if (log) log(err, batch[0].tournament_id); });
  }
  const stale = [];
  for (const id of queuedTournamentIds) {
    if (!closed.includes(id) && !(await isRunning(id))) stale.push(id);
  }
  return [...closed, ...stale];
}

module.exports = {
  isRunning, sendReminders, sendAnnouncements, queueAnnouncements, tick,
  POINTS, pointsFor, compareStanding, phaseOf, nextWeeklyStart, validateInput, endsAtOf,
  list, get, register, unregister, joinable, recordResult,
  create, update, cancel, adminList, claimReminders, finalizeDue,
  REMINDER_BEFORE_MS, CLOSE_GRACE_MS,
};
