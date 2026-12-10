'use strict';

// Tableau de bord administrateur (#311). Jours calculés à l'heure de Paris.

const express = require('express');
const { query } = require('../db');
const { requireAdmin } = require('../middleware/admin');
const presenceStore = require('../realtime/presenceStore');
const geo = require('../services/geo');
const { IP_RETENTION_DAYS } = require('../services/visits');
const config = require('../config');
const tournaments = require('../services/tournaments');
const moderation = require('../services/moderation');
const siteSettings = require('../services/siteSettings');
const { journeyStats } = require('../services/journeys');
const { EVENT_RETENTION_DAYS } = require('../services/siteEvents');
const notifier = require('../realtime/notifier');
const matchmakingStore = require('../realtime/matchmakingStore');

// Démarrage du processus : date du dernier déploiement du serveur.
const STARTED_AT = new Date().toISOString();

const router = express.Router();
router.use(requireAdmin);

const TZ = 'Europe/Paris';
const DAY = (col) => `(${col} AT TIME ZONE '${TZ}')::date`;

// Jours de la période, du plus ancien à aujourd'hui : $1 = nombre de jours.
const DAYS_SERIES = `
  SELECT generate_series(
    (NOW() AT TIME ZONE '${TZ}')::date - ($1::int - 1),
    (NOW() AT TIME ZONE '${TZ}')::date,
    INTERVAL '1 day'
  )::date AS day`;

const SINCE = `(((NOW() AT TIME ZONE '${TZ}')::date - ($1::int - 1))::timestamp AT TIME ZONE '${TZ}')`;

function parseDays(raw) {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return 30;
  return Math.min(365, Math.max(7, n));
}

// Un `date` PostgreSQL est lu par pg comme minuit à l'heure locale du processus :
// toISOString() le décalerait d'un jour hors UTC.
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => (d instanceof Date
  ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  : String(d));

async function players() {
  const { rows } = await query(`
    SELECT COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE email_verified)::int AS verified,
           (SELECT COUNT(DISTINCT gp.user_id)::int FROM game_players gp JOIN games g ON g.id = gp.game_id
             WHERE gp.user_id IS NOT NULL AND g.ended_at > NOW() - INTERVAL '1 day') AS active1d,
           (SELECT COUNT(DISTINCT gp.user_id)::int FROM game_players gp JOIN games g ON g.id = gp.game_id
             WHERE gp.user_id IS NOT NULL AND g.ended_at > NOW() - INTERVAL '7 days') AS active7d,
           (SELECT COUNT(DISTINCT gp.user_id)::int FROM game_players gp JOIN games g ON g.id = gp.game_id
             WHERE gp.user_id IS NOT NULL AND g.ended_at > NOW() - INTERVAL '30 days') AS active30d
    FROM users`);
  return rows[0];
}

// Par jour : inscriptions (et total cumulé), joueurs actifs, parties par mode,
// minutes de jeu. Une partie sans durée enregistrée (avant #311) compte 0 minute.
async function daily(days) {
  const { rows } = await query(`
    WITH d AS (${DAYS_SERIES}),
    s AS (SELECT ${DAY('created_at')} AS day, COUNT(*)::int AS n FROM users
          WHERE created_at >= ${SINCE} GROUP BY 1),
    g AS (SELECT ${DAY('g.ended_at')} AS day,
                 COUNT(*) FILTER (WHERE g.mode = 'online')::int AS online,
                 COUNT(*) FILTER (WHERE g.mode = 'ai')::int AS ai,
                 COUNT(*) FILTER (WHERE g.mode NOT IN ('online', 'ai'))::int AS other,
                 COALESCE(SUM(EXTRACT(EPOCH FROM (g.ended_at - g.created_at))) / 60, 0)::float AS minutes
          FROM games g WHERE g.ended_at >= ${SINCE} GROUP BY 1),
    a AS (SELECT ${DAY('g.ended_at')} AS day, COUNT(DISTINCT gp.user_id)::int AS n
          FROM games g JOIN game_players gp ON gp.game_id = g.id
          WHERE g.ended_at >= ${SINCE} AND gp.user_id IS NOT NULL GROUP BY 1),
    before AS (SELECT COUNT(*)::int AS n FROM users WHERE created_at < ${SINCE})
    SELECT d.day,
           COALESCE(s.n, 0) AS signups,
           (SELECT n FROM before) + SUM(COALESCE(s.n, 0)) OVER (ORDER BY d.day)::int AS total_users,
           COALESCE(a.n, 0) AS active_players,
           COALESCE(g.online, 0) AS games_online,
           COALESCE(g.ai, 0) AS games_ai,
           COALESCE(g.other, 0) AS games_other,
           COALESCE(g.minutes, 0) AS play_minutes
    FROM d LEFT JOIN s USING (day) LEFT JOIN g USING (day) LEFT JOIN a USING (day)
    ORDER BY d.day`, [days]);
  return rows.map(r => ({
    day: iso(r.day),
    signups: r.signups,
    totalUsers: Number(r.total_users),
    activePlayers: r.active_players,
    games: { online: r.games_online, ai: r.games_ai, other: r.games_other },
    playMinutes: Math.round(Number(r.play_minutes)),
  }));
}

async function playTime(days) {
  const { rows } = await query(`
    SELECT COUNT(*)::int AS games,
           COALESCE(SUM(EXTRACT(EPOCH FROM (ended_at - created_at))) / 60, 0)::float AS minutes
    FROM games
    WHERE ended_at >= ${SINCE} AND ended_at > created_at`, [days]);
  const { games, minutes } = rows[0];
  return {
    timedGames: games,
    totalMinutes: Math.round(minutes),
    averageMinutes: games ? Math.round((minutes / games) * 10) / 10 : null,
  };
}

// Durée d'une partie en minutes (0 si non enregistrée, avant #311). Les parties
// contre l'ordinateur sont déjà bornées à l'enregistrement (routes/games.js).
const MINUTES = `GREATEST(EXTRACT(EPOCH FROM (g.ended_at - g.created_at)), 0) / 60`;

// Type de partie vu par un joueur (#346) : en ligne classée (Elo modifié) ou
// amicale (invitation, défi), contre l'ordinateur, ou locale.
const KIND = `CASE
    WHEN g.mode = 'ai' THEN 'ai'
    WHEN g.mode = 'online' AND gp.rating_after IS NOT NULL THEN 'ranked'
    WHEN g.mode = 'online' THEN 'friendly'
    ELSE 'local' END`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ─── Statistiques globales par joueur (#346) ──────────────────────────────────

/**
 * Heures d'affluence : parties par jour de la semaine (1 = lundi) et heure de
 * début, à l'heure de Paris. Cases vides omises.
 */
async function heatmap(days) {
  const local = `(g.created_at AT TIME ZONE '${TZ}')`;
  const { rows } = await query(`
    SELECT EXTRACT(ISODOW FROM ${local})::int AS dow, EXTRACT(HOUR FROM ${local})::int AS hour,
           COUNT(*)::int AS games, COUNT(*) FILTER (WHERE g.mode = 'online')::int AS online
    FROM games g WHERE g.ended_at >= ${SINCE}
    GROUP BY 1, 2 ORDER BY 1, 2`, [days]);
  return rows;
}

/**
 * Rétention par semaine d'inscription : un inscrit « revient » à J+N s'il a
 * terminé une partie au moins N jours après son inscription. Seuls comptent
 * (eligible) les inscrits d'il y a N jours ou plus. Semaines entières.
 */
async function retention(days) {
  const WEEK = `date_trunc('week', u.created_at AT TIME ZONE '${TZ}')::date`;
  const FROM_WEEK = `date_trunc('week', (NOW() AT TIME ZONE '${TZ}')::date - ($1::int - 1))`;
  const window = (n) => `
           COUNT(*) FILTER (WHERE c.created_at <= NOW() - INTERVAL '${n} days')::int AS d${n}_eligible,
           COUNT(*) FILTER (WHERE r.d${n})::int AS d${n}_returned`;
  const { rows } = await query(`
    WITH c AS (
      SELECT u.id, u.created_at, ${WEEK} AS week FROM users u
      WHERE (u.created_at AT TIME ZONE '${TZ}') >= ${FROM_WEEK}),
    r AS (
      SELECT c.id,
             BOOL_OR(g.ended_at >= c.created_at + INTERVAL '1 day') AS d1,
             BOOL_OR(g.ended_at >= c.created_at + INTERVAL '7 days') AS d7,
             BOOL_OR(g.ended_at >= c.created_at + INTERVAL '30 days') AS d30
      FROM c JOIN game_players gp ON gp.user_id = c.id JOIN games g ON g.id = gp.game_id
      GROUP BY c.id)
    SELECT c.week, COUNT(*)::int AS signups, ${window(1)}, ${window(7)}, ${window(30)}
    FROM c LEFT JOIN r USING (id)
    GROUP BY c.week ORDER BY c.week`, [days]);
  const rate = (r, n) => ({ eligible: r[`d${n}_eligible`], returned: r[`d${n}_returned`] });
  return rows.map(r => ({ week: iso(r.week), signups: r.signups, d1: rate(r, 1), d7: rate(r, 7), d30: rate(r, 30) }));
}

/** Joueurs ayant joué sur la période, répartis par temps de jeu total. */
async function playTimeBuckets(days) {
  const { rows } = await query(`
    WITH m AS (
      SELECT gp.user_id, SUM(${MINUTES}) AS minutes
      FROM game_players gp JOIN games g ON g.id = gp.game_id
      WHERE gp.user_id IS NOT NULL AND g.ended_at >= ${SINCE}
      GROUP BY 1)
    SELECT COUNT(*) FILTER (WHERE minutes < 10)::int AS under10,
           COUNT(*) FILTER (WHERE minutes >= 10 AND minutes < 60)::int AS under60,
           COUNT(*) FILTER (WHERE minutes >= 60 AND minutes < 300)::int AS under300,
           COUNT(*) FILTER (WHERE minutes >= 300)::int AS over300
    FROM m`, [days]);
  return rows[0];
}

/** Fin des parties en ligne : terminées, abandonnées, temps écoulé (#346). */
async function endReasons(days) {
  const { rows } = await query(`
    SELECT COALESCE(end_reason, 'unknown') AS reason, COUNT(*)::int AS n
    FROM games WHERE mode = 'online' AND ended_at >= ${SINCE}
    GROUP BY 1`, [days]);
  const out = { normal: 0, abandon: 0, timeout: 0, unknown: 0 };
  for (const r of rows) out[r.reason] = r.n;
  return out;
}

async function visitStats(days) {
  const byDay = await query(`
    WITH d AS (${DAYS_SERIES}),
    v AS (SELECT ${DAY('created_at')} AS day, COUNT(*)::int AS visits,
                 COUNT(DISTINCT visitor_key)::int AS visitors
          FROM visits WHERE created_at >= ${SINCE} GROUP BY 1)
    SELECT d.day, COALESCE(v.visits, 0) AS visits, COALESCE(v.visitors, 0) AS visitors
    FROM d LEFT JOIN v USING (day) ORDER BY d.day`, [days]);

  const top = async (expr, limit = 10) => (await query(`
    SELECT ${expr} AS label, COUNT(*)::int AS visits, COUNT(DISTINCT visitor_key)::int AS visitors
    FROM visits WHERE created_at >= ${SINCE}
    GROUP BY 1 ORDER BY visits DESC, label LIMIT ${limit}`, [days])).rows;

  const totals = await query(`
    SELECT COUNT(*)::int AS visits,
           COUNT(DISTINCT (visitor_key, ${DAY('created_at')}))::int AS visitor_days
    FROM visits WHERE created_at >= ${SINCE}`, [days]);

  return {
    totals: totals.rows[0],
    byDay: byDay.rows.map(r => ({ day: iso(r.day), visits: r.visits, visitors: r.visitors })),
    countries: await top(`COALESCE(country, '??')`),
    cities: await top(`COALESCE(city || ', ' || country, 'Inconnue')`),
    pages: await top('path'),
    referrers: await top(`COALESCE(referrer_host, '(direct)')`),
    devices: await top('device', 3),
    campaigns: await campaigns(days),
  };
}

/**
 * Campagnes (#290) : arrivées par lien suivi (`?src=`), et comptes créés le
 * jour même par ces visiteurs (même empreinte du jour, visite connectée).
 */
async function campaigns(days) {
  const { rows } = await query(`
    WITH s AS (
      SELECT source, visitor_key, created_at FROM visits
      WHERE source IS NOT NULL AND created_at >= ${SINCE})
    SELECT s.source AS label, COUNT(*)::int AS visits,
           COUNT(DISTINCT s.visitor_key)::int AS visitors,
           (SELECT COUNT(DISTINCT u.id)::int
              FROM visits v JOIN users u ON u.id = v.user_id
             WHERE v.visitor_key IN (SELECT visitor_key FROM s s2 WHERE s2.source = s.source)
               AND u.created_at >= ${SINCE}
               AND ${DAY('u.created_at')} = ${DAY('v.created_at')}) AS signups
    FROM s GROUP BY s.source ORDER BY visits DESC, label LIMIT 20`, [days]);
  return rows;
}

async function recentVisits() {
  const { rows } = await query(`
    SELECT v.created_at, v.path, v.device, host(v.ip) AS ip, v.country, v.region, v.city,
           v.referrer_host, v.source, u.username
    FROM visits v LEFT JOIN users u ON u.id = v.user_id
    ORDER BY v.created_at DESC LIMIT 100`);
  return rows.map(r => ({
    at: r.created_at,
    path: r.path,
    device: r.device,
    ip: r.ip,
    country: r.country,
    region: r.region,
    city: r.city,
    referrer: r.referrer_host,
    source: r.source,
    username: r.username,
  }));
}

// ─── Tableau de bord en onglets (#363) ────────────────────────────────────────
// Une route par onglet : chacun ne calcule que ce qu'il affiche.

const handle = (name, fn) => async (req, res) => {
  try { res.json(await fn(req)); }
  catch (err) {
    req.log.error({ err }, `GET /admin/${name}`);
    res.status(500).json({ error: 'Erreur interne.' });
  }
};
const stamp = (days) => ({ days, generatedAt: new Date().toISOString() });

// Période précédente, de même longueur : [PREV, SINCE).
const PREV = `(${SINCE} - make_interval(days => $1::int))`;

/** Chiffres clés de la période et de la précédente. */
async function kpis(days) {
  const active = (from, to) => `(SELECT COUNT(DISTINCT gp.user_id)::int FROM game_players gp JOIN games g ON g.id = gp.game_id
      WHERE gp.user_id IS NOT NULL AND g.ended_at >= ${from}${to ? ` AND g.ended_at < ${to}` : ''})`;
  const games = (from, to) => `(SELECT COUNT(*)::int FROM games g WHERE g.mode = 'online'
      AND g.ended_at >= ${from}${to ? ` AND g.ended_at < ${to}` : ''})`;
  const minutes = (from, to) => `(SELECT COALESCE(SUM(${MINUTES}), 0)::float FROM games g
      WHERE g.ended_at >= ${from}${to ? ` AND g.ended_at < ${to}` : ''})`;
  const signups = (from, to) => `(SELECT COUNT(*)::int FROM users
      WHERE created_at >= ${from}${to ? ` AND created_at < ${to}` : ''})`;
  const { rows } = await query(`
    SELECT ${active(SINCE)} AS active, ${active(PREV, SINCE)} AS active_prev,
           ${games(SINCE)} AS games, ${games(PREV, SINCE)} AS games_prev,
           ${minutes(SINCE)} AS minutes, ${minutes(PREV, SINCE)} AS minutes_prev,
           ${signups(SINCE)} AS signups, ${signups(PREV, SINCE)} AS signups_prev`, [days]);
  const r = rows[0];
  const pair = (k, round = false) => ({
    value: round ? Math.round(Number(r[k])) : r[k],
    previous: round ? Math.round(Number(r[`${k}_prev`])) : r[`${k}_prev`],
  });
  return {
    activePlayers: pair('active'),
    onlineGames: pair('games'),
    playMinutes: pair('minutes', true),
    signups: pair('signups'),
  };
}

/** Ce qui demande une action : signalements ouverts, prochain tournoi. */
async function todo() {
  const reports = await query(`
    SELECT COUNT(*)::int AS n,
           (SELECT json_build_object('username', u.username, 'createdAt', r.created_at)
              FROM reports r JOIN users u ON u.id = r.reported_id
             WHERE r.status = 'open' ORDER BY r.created_at LIMIT 1) AS oldest
    FROM reports WHERE status = 'open'`);
  const { open } = await tournaments.list();
  const next = open.find(t => t.phase === 'running' || t.phase === 'upcoming') ?? null;
  let tournament = null;
  if (next) {
    const sent = await query(`
      SELECT COUNT(*) FILTER (WHERE sent_at IS NOT NULL)::int AS sent, COUNT(*)::int AS total
      FROM tournament_announcement_outbox WHERE tournament_id = $1`, [next.id]);
    tournament = {
      id: next.id, title: next.title, startsAt: next.startsAt, phase: next.phase, players: next.players,
      announcements: sent.rows[0],
    };
  }
  return { openReports: reports.rows[0].n, oldestReport: reports.rows[0].oldest, tournament };
}

router.get('/overview', handle('overview', async (req) => {
  const days = parseDays(req.query.days);
  const [live, figures, perDay, tasks] = await Promise.all([
    presenceStore.counts().catch(() => null), kpis(days), daily(days), todo(),
  ]);
  return {
    ...stamp(days), live, kpis: figures, todo: tasks,
    daily: perDay.map(d => ({ day: d.day, activePlayers: d.activePlayers, onlineGames: d.games.online })),
  };
}));

router.get('/stats/players', handle('stats/players', async (req) => {
  const days = parseDays(req.query.days);
  const [playerCounts, perDay, cohorts, buckets] = await Promise.all([
    players(), daily(days), retention(days), playTimeBuckets(days),
  ]);
  return { ...stamp(days), players: playerCounts, daily: perDay, retention: cohorts, playTimeBuckets: buckets };
}));

router.get('/stats/games', handle('stats/games', async (req) => {
  const days = parseDays(req.query.days);
  const [perDay, time, hours, ends] = await Promise.all([daily(days), playTime(days), heatmap(days), endReasons(days)]);
  return { ...stamp(days), daily: perDay, playTime: time, heatmap: hours, onlineEnds: ends };
}));

router.get('/stats/audience', handle('stats/audience', async (req) => {
  const days = parseDays(req.query.days);
  const [visitData, recent, geoSource] = await Promise.all([
    visitStats(days), recentVisits(), geo.sourceName().catch(() => null),
  ]);
  return { ...stamp(days), ipRetentionDays: IP_RETENTION_DAYS, geoSource, visits: { ...visitData, recent } };
}));

// Parcours des visiteurs (#368) : visites, sorties, entonnoir, abandons.
router.get('/stats/journeys', handle('stats/journeys', async (req) => {
  const days = parseDays(req.query.days);
  return { ...stamp(days), eventRetentionDays: EVENT_RETENTION_DAYS, ...(await journeyStats(query, days)) };
}));

router.get('/site', handle('site', async () => {
  const banner = await siteSettings.getBanner();
  return {
    server: { ...config.release, startedAt: STARTED_AT },
    banner: { ...banner, defaults: siteSettings.DEFAULT_BANNER, limits: siteSettings.LIMITS,
      stats: await siteSettings.bannerStats(banner.version) },
  };
}));

// Encart de la page d'accueil (#364).
router.put('/site/banner', async (req, res) => {
  try {
    const banner = await siteSettings.saveBanner(req.body, req.user.id);
    res.json({ banner: { ...banner, stats: await siteSettings.bannerStats(banner.version) } });
  } catch (err) {
    if (err instanceof siteSettings.SettingsError) return res.status(400).json({ error: err.message });
    req.log.error({ err }, 'PUT /admin/site/banner');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// ─── GET /api/admin/players?days=30&sort=minutes&dir=desc&page=1&q= ───────────
// Joueurs et leur activité sur la période (#346), triés et paginés.

const PAGE_SIZE = 50;
const SORTS = {
  minutes: 'minutes',
  games: 'games',
  wins: 'wins',
  lastGame: 'lg.last_game',
  createdAt: 'u.created_at',
  username: 'lower(u.username)',
  ratingClassic: 'u.rating_classic',
  ratingMondoubleau: 'u.rating_mondoubleau',
};

// Recherche par pseudo : les jokers de LIKE sont pris au pied de la lettre.
const likePattern = (q) => `%${q.replace(/[\\%_]/g, c => `\\${c}`)}%`;

router.get('/players', async (req, res) => {
  const days = parseDays(req.query.days);
  const sort = Object.hasOwn(SORTS, req.query.sort) ? req.query.sort : 'minutes';
  const dir = req.query.dir === 'asc' ? 'ASC' : 'DESC';
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const q = typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim().slice(0, 40) : null;
  try {
    const { rows } = await query(`
      WITH st AS (
        SELECT gp.user_id,
               COUNT(*)::int AS games,
               COUNT(*) FILTER (WHERE g.ended_at > g.created_at)::int AS timed,
               COALESCE(SUM(${MINUTES}), 0)::float AS minutes,
               COUNT(*) FILTER (WHERE ${KIND} = 'ai')::int AS ai,
               COUNT(*) FILTER (WHERE ${KIND} = 'ranked')::int AS ranked,
               COUNT(*) FILTER (WHERE ${KIND} = 'friendly')::int AS friendly,
               COUNT(*) FILTER (WHERE ${KIND} = 'local')::int AS local,
               COUNT(*) FILTER (WHERE g.variant = 'classic')::int AS classic,
               COUNT(*) FILTER (WHERE g.variant = 'mondoubleau')::int AS mondoubleau,
               COUNT(*) FILTER (WHERE gp.won IS TRUE)::int AS wins,
               COUNT(*) FILTER (WHERE gp.won IS FALSE)::int AS losses
        FROM game_players gp JOIN games g ON g.id = gp.game_id
        WHERE gp.user_id IS NOT NULL AND g.ended_at >= ${SINCE}
        GROUP BY gp.user_id),
      lg AS (
        SELECT gp.user_id, MAX(g.ended_at) AS last_game
        FROM game_players gp JOIN games g ON g.id = gp.game_id
        WHERE gp.user_id IS NOT NULL GROUP BY 1)
      SELECT u.id, u.username, u.created_at, lg.last_game,
             COALESCE(st.games, 0) AS games, COALESCE(st.timed, 0) AS timed,
             COALESCE(st.minutes, 0) AS minutes,
             COALESCE(st.ai, 0) AS ai, COALESCE(st.ranked, 0) AS ranked,
             COALESCE(st.friendly, 0) AS friendly, COALESCE(st.local, 0) AS local,
             COALESCE(st.classic, 0) AS classic, COALESCE(st.mondoubleau, 0) AS mondoubleau,
             COALESCE(st.wins, 0) AS wins, COALESCE(st.losses, 0) AS losses,
             u.rating_classic, u.rating_mondoubleau
      FROM users u LEFT JOIN st ON st.user_id = u.id LEFT JOIN lg ON lg.user_id = u.id
      WHERE $2::text IS NULL OR u.username ILIKE $2
      ORDER BY ${SORTS[sort]} ${dir} NULLS LAST, lower(u.username), u.id
      LIMIT ${PAGE_SIZE} OFFSET $3`,
    [days, q && likePattern(q), (page - 1) * PAGE_SIZE]);
    const count = await query(
      `SELECT COUNT(*)::int AS n FROM users WHERE $1::text IS NULL OR username ILIKE $1`, [q && likePattern(q)]);
    res.json({
      days, sort, dir: dir.toLowerCase(), page, pageSize: PAGE_SIZE,
      total: count.rows[0].n,
      players: rows.map(r => ({
        id: r.id,
        username: r.username,
        createdAt: r.created_at,
        lastGame: r.last_game,
        games: r.games,
        minutes: Math.round(Number(r.minutes)),
        averageMinutes: r.timed ? Math.round((Number(r.minutes) / r.timed) * 10) / 10 : null,
        byKind: { ranked: r.ranked, friendly: r.friendly, ai: r.ai, local: r.local },
        byVariant: { classic: r.classic, mondoubleau: r.mondoubleau },
        wins: r.wins,
        losses: r.losses,
        ratings: { classic: r.rating_classic, mondoubleau: r.rating_mondoubleau },
      })),
    });
  } catch (err) {
    req.log.error({ err }, 'GET /admin/players');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// ─── GET /api/admin/players/:id?days=30 ───────────────────────────────────────
// Fiche d'un joueur : temps de jeu par jour et dernières parties (#346).

router.get('/players/:id', async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Joueur introuvable.' });
  const days = parseDays(req.query.days);
  try {
    const user = await query(`
      SELECT id, username, created_at, email_verified, rating_classic, rating_mondoubleau
      FROM users WHERE id = $1`, [req.params.id]);
    if (!user.rows.length) return res.status(404).json({ error: 'Joueur introuvable.' });
    const u = user.rows[0];

    const perDay = await query(`
      WITH d AS (${DAYS_SERIES}),
      p AS (SELECT ${DAY('g.ended_at')} AS day, COUNT(*)::int AS games, SUM(${MINUTES})::float AS minutes
            FROM game_players gp JOIN games g ON g.id = gp.game_id
            WHERE gp.user_id = $2 AND g.ended_at >= ${SINCE} GROUP BY 1)
      SELECT d.day, COALESCE(p.games, 0) AS games, COALESCE(p.minutes, 0) AS minutes
      FROM d LEFT JOIN p USING (day) ORDER BY d.day`, [days, u.id]);

    const recent = await query(`
      SELECT g.ended_at, ${KIND} AS kind, g.variant, g.end_reason, ${MINUTES} AS minutes,
             gp.won, gp.score, gp.rating_before, gp.rating_after,
             (SELECT string_agg(COALESCE(u2.username, gp2.guest_name), ', ' ORDER BY gp2.seat)
                FROM game_players gp2 LEFT JOIN users u2 ON u2.id = gp2.user_id
               WHERE gp2.game_id = g.id AND gp2.id <> gp.id) AS opponents
      FROM game_players gp JOIN games g ON g.id = gp.game_id
      WHERE gp.user_id = $1 AND g.ended_at IS NOT NULL
      ORDER BY g.ended_at DESC LIMIT 20`, [u.id]);

    res.json({
      days,
      player: {
        id: u.id,
        username: u.username,
        createdAt: u.created_at,
        emailVerified: u.email_verified,
        ratings: { classic: u.rating_classic, mondoubleau: u.rating_mondoubleau },
      },
      daily: perDay.rows.map(r => ({ day: iso(r.day), games: r.games, minutes: Math.round(Number(r.minutes)) })),
      recentGames: recent.rows.map(r => ({
        endedAt: r.ended_at,
        kind: r.kind,
        variant: r.variant,
        endReason: r.end_reason,
        minutes: Math.round(Number(r.minutes)),
        won: r.won,
        score: r.score,
        ratingDelta: r.rating_before !== null && r.rating_after !== null ? r.rating_after - r.rating_before : null,
        opponents: r.opponents,
      })),
      // Modération (#360) : comportement en ligne, signalements, sanctions.
      record: await moderation.playerRecord(u.id, query),
    });
  } catch (err) {
    req.log.error({ err }, 'GET /admin/players/:id');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// ─── Tournois (#345) ──────────────────────────────────────────────────────────

router.get('/tournaments', async (req, res) => {
  try {
    res.json({ tournaments: await tournaments.adminList() });
  } catch (err) {
    req.log.error({ err }, 'GET /admin/tournaments');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

router.post('/tournaments', async (req, res) => {
  const { value, error } = tournaments.validateInput(req.body);
  if (error) return res.status(422).json({ error });
  try {
    res.status(201).json({ id: await tournaments.create(value) });
  } catch (err) {
    req.log.error({ err }, 'POST /admin/tournaments');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

router.put('/tournaments/:id', async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Tournoi introuvable.' });
  const { value, error } = tournaments.validateInput(req.body);
  if (error) return res.status(422).json({ error });
  try {
    if (!(await tournaments.update(req.params.id, value))) {
      return res.status(409).json({ error: 'Seul un tournoi qui n’a pas commencé peut être modifié.' });
    }
    res.status(204).end();
  } catch (err) {
    req.log.error({ err }, 'PUT /admin/tournaments/:id');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// Annulation : la file du tournoi est fermée par la tâche périodique.
router.post('/tournaments/:id/cancel', async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Tournoi introuvable.' });
  try {
    if (!(await tournaments.cancel(req.params.id))) {
      return res.status(409).json({ error: 'Ce tournoi est déjà terminé ou annulé.' });
    }
    res.status(204).end();
  } catch (err) {
    req.log.error({ err }, 'POST /admin/tournaments/:id/cancel');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// ─── Signalements et sanctions (#360) ─────────────────────────────────────────

const ID_RE = /^\d{1,18}$/;

router.get('/reports', async (req, res) => {
  const status = req.query.status === 'closed' ? 'closed' : 'open';
  try {
    res.json({ status, ...(await moderation.listReports(status, query)) });
  } catch (err) {
    req.log.error({ err }, 'GET /admin/reports');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

router.get('/reports/:id', async (req, res) => {
  if (!ID_RE.test(req.params.id)) return res.status(404).json({ error: 'Signalement introuvable.' });
  try {
    const report = await moderation.reportDetail(req.params.id, query);
    if (!report) return res.status(404).json({ error: 'Signalement introuvable.' });
    res.json(report);
  } catch (err) {
    req.log.error({ err }, 'GET /admin/reports/:id');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// Décision : { action: warning|mute|suspend|dismiss, duration: 24h|7d|30d|permanent, message }
router.post('/reports/:id/decision', async (req, res) => {
  if (!ID_RE.test(req.params.id)) return res.status(404).json({ error: 'Signalement introuvable.' });
  try {
    const { userId, sanction } = await moderation.decide(req.params.id, {
      action: req.body?.action, duration: req.body?.duration, message: req.body?.message, adminId: req.user.id,
    });
    if (sanction) {
      // Suspendu : sort de la file d'attente s'il y était.
      if (sanction.kind === 'suspend') await matchmakingStore.leave(userId).catch(() => {});
      // Le joueur en ligne relit son profil et voit la notification tout de suite.
      notifier.notifyUser(userId, { kind: 'sanction' });
    }
    req.log.info({ reportId: req.params.id, action: req.body?.action }, 'signalement traité');
    res.json({ ok: true, sanction });
  } catch (err) {
    if (err instanceof moderation.ModerationError) return res.status(err.status).json({ error: err.message });
    req.log.error({ err }, 'POST /admin/reports/:id/decision');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

router.get('/sanctions', handle('sanctions', async () => ({ sanctions: await moderation.activeSanctionList(query) })));

router.post('/sanctions/:id/revoke', async (req, res) => {
  if (!ID_RE.test(req.params.id)) return res.status(404).json({ error: 'Sanction introuvable.' });
  try {
    const userId = await moderation.revokeSanction(req.params.id, query);
    if (!userId) return res.status(409).json({ error: 'Sanction introuvable ou déjà levée.' });
    notifier.notifyUser(userId, { kind: 'sanction' });
    res.status(204).end();
  } catch (err) {
    req.log.error({ err }, 'POST /admin/sanctions/:id/revoke');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

module.exports = router;
