'use strict';

// Parcours des visiteurs (#368), pour l'onglet « Parcours » du tableau de bord.
//
// Une visite = les pages vues sous un même `visit_id` (tiré par le navigateur,
// oublié à la fermeture de l'onglet). Les pages vues avant #368 n'en ont pas :
// elles sont regroupées par empreinte du jour (`visitor_key` + date), ce qui
// fusionne les visites d'une même journée — approximation signalée à l'écran.
//
// Rebond : une seule page vue et aucune action (hors erreur JavaScript).

const TZ = 'Europe/Paris';
// Début de la période : $1 = nombre de jours (même définition que admin.js).
const SINCE = `(((NOW() AT TIME ZONE '${TZ}')::date - ($1::int - 1))::timestamp AT TIME ZONE '${TZ}')`;

const ORDER = 'ORDER BY created_at, seq';
const ORDER_DESC = 'ORDER BY created_at DESC, seq DESC';

// Une ligne par visite, avec ses actions.
const JOURNEYS = `
  vv AS (
    SELECT COALESCE(visit_id::text, visitor_key || ':' || (created_at AT TIME ZONE '${TZ}')::date) AS vk,
           visit_id, created_at, seq, path, device, source, referrer_host, duration_ms
    FROM visits WHERE created_at >= ${SINCE}),
  e AS (
    SELECT visit_id::text AS vk,
           COUNT(*) FILTER (WHERE name = 'game_start')::int AS starts,
           bool_or(name = 'game_end') AS finished,
           bool_or(name = 'signup_done') AS signup,
           bool_or(name = 'game_start' AND props->>'mode' = 'online') AS online,
           bool_or(name <> 'js_error') AS acted
    FROM site_events WHERE created_at >= ${SINCE} AND visit_id IS NOT NULL
    GROUP BY visit_id),
  s AS (
    SELECT vk,
           bool_or(visit_id IS NOT NULL) AS tracked,
           COUNT(*)::int AS pages,
           (array_agg(device ${ORDER}))[1] AS device,
           (array_agg(path ${ORDER}))[1] AS entry,
           (array_agg(path ${ORDER_DESC}))[1] AS exit,
           (array_agg(COALESCE('« ' || source || ' »', referrer_host, '(direct)') ${ORDER}))[1] AS origin,
           EXTRACT(EPOCH FROM MAX(created_at) - MIN(created_at)) * 1000
             + COALESCE((array_agg(duration_ms ${ORDER_DESC}))[1], 0) AS duration_ms
    FROM vv GROUP BY vk),
  j AS (
    SELECT s.*, COALESCE(e.starts, 0) AS starts, COALESCE(e.finished, FALSE) AS finished,
           COALESCE(e.signup, FALSE) AS signup, COALESCE(e.online, FALSE) AS online,
           (s.pages = 1 AND NOT COALESCE(e.acted, FALSE)) AS bounce
    FROM s LEFT JOIN e ON s.tracked AND e.vk = s.vk)`;

// Agrégats d'un groupe de visites (par appareil, par origine).
const GROUP_METRICS = `
  COUNT(*)::int AS visits,
  COUNT(*) FILTER (WHERE bounce)::int AS bounces,
  COUNT(*) FILTER (WHERE starts > 0)::int AS played,
  COUNT(*) FILTER (WHERE signup)::int AS signups`;

async function visitJourneys(query, days) {
  const { rows } = await query(`
    WITH ${JOURNEYS}
    SELECT
      (SELECT json_build_object(
         'visits', COUNT(*)::int,
         'tracked', COUNT(*) FILTER (WHERE tracked)::int,
         'bounces', COUNT(*) FILTER (WHERE bounce)::int,
         'pages', COALESCE(SUM(pages), 0)::int,
         'medianMs', percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE tracked))
       FROM j) AS totals,
      (SELECT json_build_object(
         'visits', COUNT(*)::int,
         'played', COUNT(*) FILTER (WHERE starts > 0)::int,
         'finished', COUNT(*) FILTER (WHERE finished)::int,
         'replayed', COUNT(*) FILTER (WHERE starts > 1)::int,
         'signup', COUNT(*) FILTER (WHERE signup)::int,
         'online', COUNT(*) FILTER (WHERE online)::int)
       FROM j WHERE tracked) AS funnel,
      (SELECT COALESCE(json_agg(x), '[]') FROM (
         SELECT entry AS label, COUNT(*)::int AS visits, COUNT(*) FILTER (WHERE bounce)::int AS bounces
         FROM j GROUP BY entry ORDER BY visits DESC, label LIMIT 10) x) AS entries,
      (SELECT COALESCE(json_agg(x), '[]') FROM (
         SELECT ex.label, ex.exits, pv.views
         FROM (SELECT exit AS label, COUNT(*)::int AS exits FROM j GROUP BY exit) ex
         JOIN (SELECT path AS label, COUNT(*)::int AS views FROM vv GROUP BY path) pv USING (label)
         ORDER BY ex.exits DESC, ex.label LIMIT 10) x) AS exits,
      (SELECT COALESCE(json_agg(x), '[]') FROM (
         SELECT path AS label, COUNT(*)::int AS views,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) AS "medianMs"
         FROM vv WHERE duration_ms IS NOT NULL
         GROUP BY path ORDER BY views DESC, label LIMIT 10) x) AS "pageTimes",
      (SELECT COALESCE(json_agg(x), '[]') FROM (
         SELECT device AS label, ${GROUP_METRICS} FROM j GROUP BY device ORDER BY visits DESC, label) x) AS devices,
      (SELECT COALESCE(json_agg(x), '[]') FROM (
         SELECT origin AS label, ${GROUP_METRICS} FROM j GROUP BY origin ORDER BY visits DESC, label LIMIT 12) x) AS origins
  `, [days]);
  const r = rows[0];
  const medianMs = r.totals.medianMs == null ? null : Math.round(r.totals.medianMs);
  return {
    totals: { ...r.totals, medianMs },
    funnel: r.funnel,
    entries: r.entries,
    exits: r.exits,
    pageTimes: r.pageTimes.map(p => ({ ...p, medianMs: Math.round(p.medianMs) })),
    devices: r.devices,
    origins: r.origins,
  };
}

/** Tranche d'attente en file, en secondes. */
const WAIT_BUCKETS = [
  { label: 'moins de 30 s', max: 30 },
  { label: '30 s à 1 min', max: 60 },
  { label: '1 à 2 min', max: 120 },
  { label: '2 à 5 min', max: 300 },
  { label: 'plus de 5 min', max: Infinity },
];

/** Moment de l'abandon : la coupe, puis le numéro de la main (4 et plus groupés). */
function abandonMoment(phase, hand) {
  if (phase === 'cut' || phase === 'cutReveal' || !hand) return 'Coupe';
  return hand >= 4 ? 'Main 4 et +' : `Main ${hand}`;
}
const MOMENTS = ['Coupe', 'Main 1', 'Main 2', 'Main 3', 'Main 4 et +'];

async function eventStats(query, days) {
  const games = await query(`
    SELECT props->>'mode' AS mode, props->>'difficulty' AS difficulty,
           COUNT(*) FILTER (WHERE name = 'game_start')::int AS started,
           COUNT(*) FILTER (WHERE name = 'game_end')::int AS finished,
           COUNT(*) FILTER (WHERE name = 'game_abandon' AND props->>'how' = 'quit')::int AS quit,
           COUNT(*) FILTER (WHERE name = 'game_abandon' AND props->>'how' = 'leave')::int AS left,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY (props->>'elapsedS')::int)
             FILTER (WHERE name = 'game_abandon') AS "abandonMedianS"
    FROM site_events
    WHERE created_at >= ${SINCE} AND name IN ('game_start', 'game_end', 'game_abandon') AND props ? 'mode'
    GROUP BY 1, 2 ORDER BY started DESC, 2`, [days]);

  const abandons = await query(`
    SELECT props->>'phase' AS phase, (props->>'hand')::int AS hand, COUNT(*)::int AS n
    FROM site_events WHERE created_at >= ${SINCE} AND name = 'game_abandon'
    GROUP BY 1, 2`, [days]);
  const byMoment = new Map(MOMENTS.map(m => [m, 0]));
  for (const r of abandons.rows) {
    const m = abandonMoment(r.phase, r.hand);
    byMoment.set(m, byMoment.get(m) + r.n);
  }

  const queue = await query(`
    SELECT name, props->>'how' AS how, (props->>'waitedS')::int AS waited
    FROM site_events WHERE created_at >= ${SINCE} AND name IN ('queue_join', 'match_found', 'queue_leave')`, [days]);
  const median = (xs) => {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
  };
  const found = queue.rows.filter(r => r.name === 'match_found' && r.waited != null).map(r => r.waited);
  const leaves = queue.rows.filter(r => r.name === 'queue_leave');
  const leftWaits = leaves.filter(r => r.waited != null).map(r => r.waited);

  const counts = await query(`
    SELECT name, COALESCE(props->>'target', props->>'where', props->>'method', '') AS label, COUNT(*)::int AS n
    FROM site_events
    WHERE created_at >= ${SINCE} AND name IN ('home_click', 'rules_open', 'signup_start', 'signup_done')
    GROUP BY 1, 2 ORDER BY n DESC`, [days]);
  const pick = (name) => counts.rows.filter(r => r.name === name).map(r => ({ label: r.label, count: r.n }));

  const errors = await query(`
    SELECT props->>'message' AS label, COUNT(*)::int AS count, MAX(created_at) AS last
    FROM site_events WHERE created_at >= ${SINCE} AND name = 'js_error'
    GROUP BY 1 ORDER BY count DESC, label LIMIT 10`, [days]);

  return {
    games: games.rows.map(g => ({
      ...g, abandonMedianS: g.abandonMedianS == null ? null : Math.round(g.abandonMedianS),
    })),
    abandonMoments: MOMENTS.map(label => ({ label, count: byMoment.get(label) })),
    queue: {
      joins: queue.rows.filter(r => r.name === 'queue_join').length,
      found: found.length,
      left: leaves.length,
      leftBy: ['cancel', 'leave', 'error'].map(how => ({ how, count: leaves.filter(r => r.how === how).length })),
      foundMedianS: median(found),
      leftMedianS: median(leftWaits),
      leftWaits: WAIT_BUCKETS.map((b, i) => ({
        label: b.label,
        count: leftWaits.filter(w => w < b.max && (i === 0 || w >= WAIT_BUCKETS[i - 1].max)).length,
      })),
    },
    homeClicks: pick('home_click'),
    rulesOpens: pick('rules_open'),
    signups: { started: pick('signup_start').reduce((n, r) => n + r.count, 0), done: pick('signup_done') },
    errors: errors.rows,
  };
}

async function journeyStats(query, days) {
  const [visits, events] = await Promise.all([visitJourneys(query, days), eventStats(query, days)]);
  return { ...visits, events };
}

module.exports = { journeyStats, abandonMoment };
