'use strict';

// Tableau de bord administrateur et mesure d'audience (#311).

process.env.REDIS_URL = process.env.REDIS_URL || 'redis://mock';

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const supertest = require('supertest');

const { useMockRedis, closeRedis } = require('./helpers/redis');
const { pool, query } = require('../src/db');
const app = require('../src/app');
const siteSettings = require('../src/services/siteSettings');
const geo = require('../src/services/geo');
const visits = require('../src/services/visits');
const { recordMatch } = require('../src/services/matchRecorder');
const { signToken } = require('../src/middleware/auth');

const request = supertest(app);

// Domaine propre au fichier : les tests tournent en parallèle sur la même base.
const DOMAIN = '@admindashboard.invalid';
// Chemins propres au fichier, pour ne compter que ses visites.
const PAGE = `/test-admin-${process.pid}`;
const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0';
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148';

// Base de géolocalisation factice : pas de fichier DB-IP en test.
const FAKE_GEO = {
  get: (ip) => (ip === '203.0.113.7'
    ? { country: { iso_code: 'FR' }, subdivisions: [{ names: { en: 'Centre-Val de Loire' } }], city: { names: { en: 'Vendôme' } } }
    : null),
};

async function cleanup() {
  await pool.query(`DELETE FROM visits WHERE path LIKE $1`, [`${PAGE}%`]);
  await pool.query(
    `DELETE FROM games WHERE id IN (
       SELECT gp.game_id FROM game_players gp JOIN users u ON u.id = gp.user_id WHERE u.email LIKE '%' || $1)`,
    [DOMAIN]
  );
  await pool.query(`DELETE FROM users WHERE email LIKE '%' || $1`, [DOMAIN]);
}

let seq = 0;
async function createUser({ admin = false } = {}) {
  const username = `adm_${process.pid}_${++seq}`;
  const { rows } = await pool.query(
    `INSERT INTO users (username, email, password_hash, email_verified, is_admin)
     VALUES ($1, $2, 'x', TRUE, $3) RETURNING id, username`,
    [username, `${username}${DOMAIN}`, admin]
  );
  return { ...rows[0], token: signToken({ id: rows[0].id, username }) };
}

const visit = (path, { ua = BROWSER, ip = '203.0.113.7', token, referrer, source } = {}) => {
  const req = request.post('/api/visits')
    .set('User-Agent', ua)
    .set('X-Forwarded-For', ip)
    .send({ path, referrer, source });
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
};

// Lecture seule de la présence (compteurs en direct) : l'index 15 est partagé
// avec d'autres fichiers qui ne font eux aussi que lire.
before(() => { useMockRedis(15); geo.setReader(FAKE_GEO); });
beforeEach(cleanup);
after(async () => {
  await cleanup();
  geo.setReader(null);
  await pool.end();
  await closeRedis();
});

// ─── Accès ────────────────────────────────────────────────────────────────────

test('le tableau de bord exige une session, puis le droit administrateur', async () => {
  const player = await createUser();
  for (const path of ['/overview', '/stats/players', '/stats/games', '/stats/audience', '/site', '/sanctions']) {
    assert.equal((await request.get(`/api/admin${path}`)).status, 401, path);
    const res = await request.get(`/api/admin${path}`).set('Authorization', `Bearer ${player.token}`);
    assert.equal(res.status, 403, path);
    assert.equal(res.body.visits, undefined);
  }
});

test('/users/me indique le droit administrateur', async () => {
  const [player, admin] = [await createUser(), await createUser({ admin: true })];
  const me = (u) => request.get('/api/users/me').set('Authorization', `Bearer ${u.token}`);
  assert.equal((await me(player)).body.isAdmin, false);
  assert.equal((await me(admin)).body.isAdmin, true);
});

// ─── Visites ──────────────────────────────────────────────────────────────────

test('une visite est enregistrée avec sa localisation, sans requête ni code d’invitation', async () => {
  const user = await createUser();
  assert.equal((await visit(`${PAGE}?utm=x#ancre`, { token: user.token, referrer: 'https://www.facebook.com/groupe' })).status, 204);
  assert.equal((await visit(`${PAGE}/i/k7m3qx`.replace(PAGE, ''), {})).status, 204);

  const { rows } = await pool.query(
    `SELECT path, host(ip) AS ip, country, region, city, device, referrer_host, user_id, visitor_key
     FROM visits WHERE path = $1`, [PAGE]);
  assert.equal(rows.length, 1);
  assert.deepEqual(
    { ...rows[0], visitor_key: rows[0].visitor_key.length },
    { path: PAGE, ip: '203.0.113.7', country: 'FR', region: 'Centre-Val de Loire', city: 'Vendôme',
      device: 'desktop', referrer_host: 'facebook.com', user_id: user.id, visitor_key: 32 },
  );
  const invite = await pool.query(`SELECT 1 FROM visits WHERE path = '/i/:code' AND created_at > NOW() - INTERVAL '1 minute'`);
  assert.ok(invite.rows.length >= 1);
  await pool.query(`DELETE FROM visits WHERE path = '/i/:code' AND host(ip) = '203.0.113.7'`);
});

test('robots, chemins invalides et IP inconnues', async () => {
  await visit(PAGE, { ua: 'Googlebot/2.1 (+http://www.google.com/bot.html)' });
  await visit(PAGE, { ua: '' });
  await visit('https://ailleurs.example/page');
  await visit(`${PAGE}/inconnu`, { ip: '198.51.100.1', ua: PHONE });

  const { rows } = await pool.query(
    `SELECT path, country, city, device FROM visits WHERE path LIKE $1`, [`${PAGE}%`]);
  assert.deepEqual(rows, [{ path: `${PAGE}/inconnu`, country: null, city: null, device: 'mobile' }]);
});

test('les IP de plus de 30 jours sont effacées, le reste de la visite est gardé', async () => {
  await visit(PAGE);
  await visit(`${PAGE}/ancienne`);
  await pool.query(
    `UPDATE visits SET created_at = NOW() - INTERVAL '31 days' WHERE path = $1`, [`${PAGE}/ancienne`]);

  assert.ok((await visits.purgeOldIps(query)) >= 1);
  const { rows } = await pool.query(
    `SELECT path, host(ip) AS ip, city FROM visits WHERE path LIKE $1 ORDER BY path`, [`${PAGE}%`]);
  assert.deepEqual(rows, [
    { path: PAGE, ip: '203.0.113.7', city: 'Vendôme' },
    { path: `${PAGE}/ancienne`, ip: null, city: 'Vendôme' },
  ]);
});

test('l’empreinte du visiteur change chaque jour et ne contient pas l’IP', () => {
  const a = visits.visitorKey('203.0.113.7', BROWSER, '2026-11-06');
  assert.equal(a, visits.visitorKey('203.0.113.7', BROWSER, '2026-11-06'));
  assert.notEqual(a, visits.visitorKey('203.0.113.7', BROWSER, '2026-11-07'));
  assert.notEqual(a, visits.visitorKey('203.0.113.8', BROWSER, '2026-11-06'));
  assert.ok(!a.includes('203'));
});

test('type d’appareil', () => {
  assert.equal(visits.deviceOf(PHONE), 'mobile');
  assert.equal(visits.deviceOf('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)'), 'tablet');
  assert.equal(visits.deviceOf('Mozilla/5.0 (Linux; Android 15; SM-X710)'), 'tablet');
  assert.equal(visits.deviceOf('Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile'), 'mobile');
  assert.equal(visits.deviceOf(BROWSER), 'desktop');
});

// ─── Tableau de bord ──────────────────────────────────────────────────────────

test('le tableau de bord agrège joueurs, temps de jeu et visites', async () => {
  const admin = await createUser({ admin: true });
  const [a, b] = [await createUser(), await createUser()];
  await visit(PAGE, { token: a.token });
  await visit(PAGE, { ua: PHONE });

  // Partie en ligne de 12 minutes, mesurée par le serveur.
  await recordMatch({
    variant: 'classic', target: 3, rated: false, startedAt: Date.now() - 12 * 60 * 1000,
    players: [
      { userId: a.id, name: a.username, seat: 0, score: 3, won: true, facts: {} },
      { userId: b.id, name: b.username, seat: 1, score: 1, won: false, facts: {} },
    ],
  });
  // Partie contre l'ordinateur : durée déclarée, bornée à 3 h.
  const save = await request.post('/api/games').set('Authorization', `Bearer ${a.token}`).send({
    mode: 'ai', variant: 'classic', playerCount: 2, targetScore: 3, difficulty: 'normal', durationSec: 999999,
    players: [{ userId: a.id, score: 3, won: true }, { guestName: 'IA', score: 0, won: false }],
  });
  assert.equal(save.status, 201);
  const durations = await pool.query(
    `SELECT g.mode, ROUND(EXTRACT(EPOCH FROM (g.ended_at - g.created_at)) / 60)::int AS minutes
     FROM games g JOIN game_players gp ON gp.game_id = g.id
     WHERE gp.user_id = $1 ORDER BY g.mode`, [a.id]);
  assert.deepEqual(durations.rows, [{ mode: 'ai', minutes: 180 }, { mode: 'online', minutes: 12 }]);

  const get = async (path) => {
    const res = await request.get(`/api/admin${path}`).set('Authorization', `Bearer ${admin.token}`);
    assert.equal(res.status, 200, path);
    return res.body;
  };
  const players = await get('/stats/players?days=7');
  assert.equal(players.days, 7);
  assert.equal(players.daily.length, 7);
  assert.ok(players.daily[6].signups >= 3);
  assert.ok(players.daily[6].activePlayers >= 2);
  assert.ok(players.players.active1d >= 2);

  const games = await get('/stats/games?days=7');
  const today = games.daily[6];
  assert.ok(today.games.online >= 1 && today.games.ai >= 1);
  assert.ok(today.playMinutes >= 192);
  assert.ok(games.playTime.timedGames >= 2);

  const audience = await get('/stats/audience?days=7');
  assert.equal(audience.ipRetentionDays, 30);
  assert.equal(audience.geoSource, 'test', 'base de géolocalisation utilisée');
  assert.ok(audience.visits.byDay[6].visits >= 2);
  assert.ok(audience.visits.pages.some(p => p.label === PAGE && p.visits === 2 && p.visitors === 2));

  // Version déployée : « dev » hors image Docker, date de démarrage du serveur.
  const site = await get('/site');
  assert.equal(site.server.version, 'dev');
  assert.ok(!Number.isNaN(Date.parse(site.server.startedAt)));

  const overview = await get('/overview?days=7');
  assert.ok(overview.kpis.onlineGames.value >= 1);
  assert.ok(overview.kpis.activePlayers.value >= 2);
  assert.ok(overview.kpis.playMinutes.value >= 192);
  assert.ok(overview.daily[6].onlineGames >= 1);
  assert.equal(typeof overview.todo.openReports, 'number');

  const mine = audience.visits.recent.filter(v => v.path === PAGE);
  assert.equal(mine.length, 2);
  const fromA = mine.find(v => v.username === a.username);
  assert.equal(fromA.ip, '203.0.113.7');
  assert.equal(fromA.city, 'Vendôme');
});

test('campagnes : arrivées par lien suivi et inscriptions du jour (#290)', async () => {
  // Noms propres au fichier et au processus : les campagnes sont agrégées sur toute la base.
  const SRC = `affiche-${process.pid}`;
  const OTHER = `facebook-${process.pid}`;
  const ip = '198.51.100.9';
  await visit(PAGE, { ip, source: SRC.toUpperCase() });
  // Le même visiteur s'inscrit, puis revient connecté : compté comme inscrit.
  const newcomer = await createUser();
  await visit(`${PAGE}/jouer`, { ip, token: newcomer.token });
  await visit(PAGE, { ip: '198.51.100.10', ua: PHONE, source: SRC });
  await visit(PAGE, { ip: '198.51.100.11', source: OTHER });
  await visit(PAGE, { ip: '198.51.100.12', source: 'pas une campagne !' });

  const { rows } = await pool.query(`SELECT source FROM visits WHERE path LIKE $1 ORDER BY id`, [`${PAGE}%`]);
  assert.deepEqual(rows.map(r => r.source), [SRC, null, SRC, OTHER, null]);

  const admin = await createUser({ admin: true });
  const res = await request.get('/api/admin/stats/audience?days=7').set('Authorization', `Bearer ${admin.token}`);
  const byLabel = Object.fromEntries(res.body.visits.campaigns.map(c => [c.label, c]));
  assert.deepEqual(byLabel[SRC], { label: SRC, visits: 2, visitors: 2, signups: 1 });
  assert.deepEqual(byLabel[OTHER], { label: OTHER, visits: 1, visitors: 1, signups: 0 });
  assert.equal(res.body.visits.recent.find(v => v.path === PAGE && v.source === OTHER)?.source, OTHER);
});

test('nom de campagne nettoyé', () => {
  assert.equal(visits.cleanSource(' QR-Affiche_1 '), 'qr-affiche_1');
  assert.equal(visits.cleanSource(''), null);
  assert.equal(visits.cleanSource('a b'), null);
  assert.equal(visits.cleanSource('x'.repeat(41)), null);
  assert.equal(visits.cleanSource(42), null);
});

test('la période est bornée entre 7 et 365 jours', async () => {
  const admin = await createUser({ admin: true });
  const get = (q) => request.get(`/api/admin/overview${q}`).set('Authorization', `Bearer ${admin.token}`);
  assert.equal((await get('?days=2')).body.days, 7);
  assert.equal((await get('?days=9999')).body.days, 365);
  assert.equal((await get('?days=abc')).body.days, 30);
  assert.equal((await get('')).body.daily.length, 30);
});

// ─── Statistiques par joueur (#346) ───────────────────────────────────────────

// Partie en ligne de `minutes` minutes entre deux comptes du fichier.
const online = (winner, loser, { minutes = 10, rated = true, endReason, variant = 'classic' } = {}) => recordMatch({
  variant, target: 3, rated, endReason, startedAt: Date.now() - minutes * 60 * 1000,
  players: [
    { userId: winner.id, name: winner.username, seat: 0, score: 3, won: true, facts: {} },
    { userId: loser.id, name: loser.username, seat: 1, score: 1, won: false, facts: {} },
  ],
});

const aiGame = (user, durationSec) => request.post('/api/games').set('Authorization', `Bearer ${user.token}`).send({
  mode: 'ai', variant: 'mondoubleau', playerCount: 2, targetScore: 3, difficulty: 'normal', durationSec,
  players: [{ userId: user.id, score: 1, won: false }, { guestName: 'IA', score: 3, won: true }],
});

const adminGet = (admin, path) => request.get(`/api/admin${path}`).set('Authorization', `Bearer ${admin.token}`);
// Joueurs de ce processus seulement : le `_` du préfixe est cherché tel quel.
const MINE = `q=adm_${process.pid}_`;

test('statistiques par joueur : session puis droit administrateur exigés', async () => {
  const player = await createUser();
  assert.equal((await request.get('/api/admin/players')).status, 401);
  assert.equal((await request.get(`/api/admin/players/${player.id}`)).status, 401);
  assert.equal((await adminGet(player, '/players')).status, 403);
  assert.equal((await adminGet(player, `/players/${player.id}`)).status, 403);
});

test('la fin d’une partie en ligne est enregistrée', async () => {
  const [a, b] = [await createUser(), await createUser()];
  await online(a, b, { endReason: 'abandon' });
  await online(a, b, { endReason: 'n’importe quoi' });
  await online(a, b, {});
  const { rows } = await pool.query(
    `SELECT g.end_reason FROM games g JOIN game_players gp ON gp.game_id = g.id
     WHERE gp.user_id = $1 ORDER BY g.end_reason`, [a.id]);
  assert.deepEqual(rows.map(r => r.end_reason), ['abandon', 'normal', 'normal']);
});

test('tableau des joueurs : temps de jeu, parties par type et variante, Elo', async () => {
  const admin = await createUser({ admin: true });
  const [a, b, idle] = [await createUser(), await createUser(), await createUser()];
  await online(a, b, { minutes: 12 });                        // classée
  await online(b, a, { minutes: 20, rated: false });          // amicale
  assert.equal((await aiGame(a, 8 * 60)).status, 201);        // contre l'ordinateur

  const res = await adminGet(admin, `/players?days=7&${MINE}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 4, 'tous les comptes, même sans partie');
  assert.equal(res.body.sort, 'minutes');
  // Plus de temps de jeu d'abord ; à égalité (0 min), ordre alphabétique.
  assert.deepEqual(res.body.players.map(p => p.username),
    [a.username, b.username, ...[admin.username, idle.username].sort()]);

  const [pa, pb] = res.body.players;
  assert.equal(pa.username, a.username);
  assert.equal(pa.games, 3);
  assert.equal(pa.minutes, 40);
  assert.equal(pa.averageMinutes, 13.3);
  assert.deepEqual(pa.byKind, { ranked: 1, friendly: 1, ai: 1, local: 0 });
  assert.deepEqual(pa.byVariant, { classic: 2, mondoubleau: 1 });
  assert.deepEqual([pa.wins, pa.losses], [1, 2]);
  assert.ok(pa.ratings.classic > 1500, 'Elo gagné en classée');
  assert.equal(pa.ratings.mondoubleau, 1500);
  assert.ok(pa.lastGame);
  assert.equal(pb.minutes, 32);
  assert.deepEqual(pb.byKind, { ranked: 1, friendly: 1, ai: 0, local: 0 });

  const none = res.body.players.find(p => p.username === idle.username);
  assert.deepEqual([none.games, none.minutes, none.averageMinutes, none.lastGame], [0, 0, null, null]);
});

test('tableau des joueurs : tri, pagination et recherche', async () => {
  const admin = await createUser({ admin: true });
  const [a, b] = [await createUser(), await createUser()];
  await online(a, b, { minutes: 5 });

  const byName = await adminGet(admin, `/players?days=7&${MINE}&sort=username&dir=asc`);
  const names = byName.body.players.map(p => p.username);
  assert.deepEqual(names, [...names].sort((x, y) => x.localeCompare(y)));
  assert.equal(byName.body.dir, 'asc');

  // Tri inconnu : temps de jeu, décroissant.
  const fallback = await adminGet(admin, `/players?days=7&${MINE}&sort=password_hash;--`);
  assert.equal(fallback.body.sort, 'minutes');
  assert.equal(fallback.body.dir, 'desc');

  const one = await adminGet(admin, `/players?days=7&q=${b.username}`);
  assert.deepEqual(one.body.players.map(p => p.username), [b.username]);
  // Les jokers de LIKE ne sont pas interprétés.
  assert.equal((await adminGet(admin, '/players?days=7&q=%25')).body.total, 0);

  const page2 = await adminGet(admin, `/players?days=7&${MINE}&page=2`);
  assert.equal(page2.body.page, 2);
  assert.deepEqual(page2.body.players, []);
  assert.equal(page2.body.total, 3);
});

test('fiche d’un joueur : temps de jeu par jour et dernières parties', async () => {
  const admin = await createUser({ admin: true });
  const [a, b] = [await createUser(), await createUser()];
  await online(a, b, { minutes: 12, endReason: 'timeout' });
  assert.equal((await aiGame(a, 6 * 60)).status, 201);

  const res = await adminGet(admin, `/players/${a.id}?days=7`);
  assert.equal(res.status, 200);
  assert.equal(res.body.player.username, a.username);
  assert.equal(res.body.daily.length, 7);
  assert.deepEqual(res.body.daily[6], { day: res.body.daily[6].day, games: 2, minutes: 18 });

  const [ai, match] = res.body.recentGames;
  assert.deepEqual(
    { kind: ai.kind, variant: ai.variant, minutes: ai.minutes, won: ai.won, opponents: ai.opponents, ratingDelta: ai.ratingDelta },
    { kind: 'ai', variant: 'mondoubleau', minutes: 6, won: false, opponents: 'IA', ratingDelta: null });
  assert.equal(match.kind, 'ranked');
  assert.equal(match.endReason, 'timeout');
  assert.equal(match.opponents, b.username);
  assert.ok(match.ratingDelta > 0);

  assert.equal((await adminGet(admin, '/players/pas-un-uuid')).status, 404);
  assert.equal((await adminGet(admin, '/players/00000000-0000-4000-8000-000000000000')).status, 404);
});

test('affluence, rétention, répartition du temps de jeu et fins de partie', async () => {
  const admin = await createUser({ admin: true });
  const [a, b] = [await createUser(), await createUser()];
  // Inscrit il y a 10 jours, revenu jouer aujourd'hui.
  await pool.query(`UPDATE users SET created_at = NOW() - INTERVAL '10 days' WHERE id = $1`, [a.id]);
  await online(a, b, { minutes: 15, endReason: 'abandon' });
  // Partie d'hier, commencée à 21 h 10 (heure de Paris).
  const { gameId } = await online(b, a, { minutes: 5 });
  const when = await pool.query(`
    UPDATE games SET
      created_at = (((NOW() AT TIME ZONE 'Europe/Paris')::date - 1 + TIME '21:10') AT TIME ZONE 'Europe/Paris'),
      ended_at   = (((NOW() AT TIME ZONE 'Europe/Paris')::date - 1 + TIME '21:25') AT TIME ZONE 'Europe/Paris')
    WHERE id = $1
    RETURNING EXTRACT(ISODOW FROM created_at AT TIME ZONE 'Europe/Paris')::int AS dow`, [gameId]);

  const d = {
    ...(await adminGet(admin, '/stats/players?days=30')).body,
    ...(await adminGet(admin, '/stats/games?days=30')).body,
  };
  const cell = d.heatmap.find(c => c.dow === when.rows[0].dow && c.hour === 21);
  assert.ok(cell && cell.games >= 1 && cell.online >= 1, 'partie d’hier à 21 h');

  const week = await pool.query(
    `SELECT date_trunc('week', created_at AT TIME ZONE 'Europe/Paris')::date::text AS w FROM users WHERE id = $1`, [a.id]);
  const cohort = d.retention.find(r => r.week === week.rows[0].w);
  assert.ok(cohort, 'semaine d’inscription présente');
  assert.ok(cohort.d1.returned >= 1 && cohort.d7.returned >= 1);
  assert.ok(cohort.d1.eligible >= cohort.d1.returned);
  // Personne de cette semaine n'a encore 30 jours d'ancienneté.
  assert.deepEqual(cohort.d30, { eligible: 0, returned: 0 });
  // Inscrits du jour : pas encore mesurables à J+1.
  const thisWeek = d.retention.at(-1);
  assert.ok(thisWeek.signups >= 2);

  const buckets = d.playTimeBuckets;
  assert.ok(buckets.under10 + buckets.under60 + buckets.under300 + buckets.over300 >= 2);
  assert.ok(buckets.under60 >= 2, 'a et b ont joué 20 minutes');
  assert.ok(d.onlineEnds.abandon >= 1 && d.onlineEnds.normal >= 1);
});

// ─── Géolocalisation (MaxMind puis DB-IP) ─────────────────────────────────────

test('la base MaxMind passe avant DB-IP, DB-IP sert de secours', () => {
  const [maxmind, dbip] = geo.SOURCES;
  assert.equal(geo.pickSource(p => p === maxmind.path || p === dbip.path), maxmind);
  assert.equal(geo.pickSource(p => p === dbip.path), dbip);
  assert.equal(geo.pickSource(() => false), null);
});

test('les noms de lieux sont en français quand la base les fournit', async () => {
  geo.setReader({
    get: () => ({
      country: { iso_code: 'FR' },
      subdivisions: [{ names: { en: 'Pays de the Loire', fr: 'Pays de la Loire' } }],
      city: { names: { en: 'Le Mans', fr: 'Le Mans' } },
    }),
  });
  try {
    assert.deepEqual(await geo.locate('90.104.126.56'), { country: 'FR', region: 'Pays de la Loire', city: 'Le Mans' });
  } finally {
    geo.setReader(FAKE_GEO);
  }
});

test('accueil : chiffres de la période comparés à la période précédente (#363)', async () => {
  const admin = await createUser({ admin: true });
  const [a, b] = [await createUser(), await createUser()];
  // Les totaux sont globaux et d'autres fichiers ajoutent ou suppriment des
  // parties en parallèle : la partie « précédente » est placée il y a 400 jours
  // (période précédente d'une année), où aucun autre test n'écrit.
  const before = (await adminGet(admin, '/overview?days=365')).body.kpis;
  await online(a, b, { minutes: 8 });
  const { gameId } = await online(b, a, { minutes: 6 });
  await pool.query(`UPDATE games SET created_at = created_at - INTERVAL '400 days', ended_at = ended_at - INTERVAL '400 days'
                    WHERE id = $1`, [gameId]);
  const after = (await adminGet(admin, '/overview?days=365')).body.kpis;
  assert.equal(after.onlineGames.previous - before.onlineGames.previous, 1);
  assert.ok(after.onlineGames.value >= 1 && after.activePlayers.value >= 2);
  assert.ok(after.playMinutes.previous - before.playMinutes.previous >= 5);
});

test('encart de l’accueil : texte modifiable, versions, clics comptés (#364)', async () => {
  // Seul fichier à toucher l'encart : on repart du texte par défaut.
  await pool.query(`DELETE FROM site_settings WHERE key = 'banner'`);
  await pool.query('DELETE FROM banner_events');
  const admin = await createUser({ admin: true });
  const player = await createUser();

  const initial = (await request.get('/api/site/banner')).body;
  assert.deepEqual(initial, { enabled: true, ...pick(siteSettings.DEFAULT_BANNER), version: 0 });

  const put = (body, who = admin) => request.put('/api/admin/site/banner').set('Authorization', `Bearer ${who.token}`).send(body);
  assert.equal((await put({ headline: 'x' }, player)).status, 403);
  assert.equal((await put({ headline: '' })).status, 400);
  assert.equal((await put({ headline: 'x'.repeat(91) })).status, 400);

  const saved = await put({ enabled: true, eyebrow: 'Annonce', headline: 'Tournoi dimanche !', body: 'Venez nombreux.\nÀ 15 h.' });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.banner.version, 1);
  const shown = (await request.get('/api/site/banner')).body;
  assert.equal(shown.headline, 'Tournoi dimanche !');
  assert.equal(shown.body, 'Venez nombreux.\nÀ 15 h.');

  // Clics : comptés pour la version affichée, ignorés pour une ancienne ou un type inconnu.
  for (const kind of ['share', 'copy', 'copy', 'close', 'hack']) {
    assert.equal((await request.post('/api/site/banner/events').send({ kind, version: 1 })).status, 204);
  }
  await request.post('/api/site/banner/events').send({ kind: 'share', version: 0 });
  let site = (await adminGet(admin, '/site')).body;
  assert.deepEqual(site.banner.stats, { share: 1, copy: 2, close: 1 });
  assert.equal(site.banner.defaults.eyebrow, siteSettings.DEFAULT_BANNER.eyebrow);

  // Masquer sans changer le texte : même version, l'accueil n'affiche rien.
  const hidden = await put({ ...shown, enabled: false });
  assert.equal(hidden.body.banner.version, 1);
  assert.deepEqual((await request.get('/api/site/banner')).body, { enabled: false });

  // Nouveau texte : nouvelle version, compteurs repartis de zéro.
  await put({ ...shown, enabled: true, headline: 'Autre accroche' });
  site = (await adminGet(admin, '/site')).body;
  assert.equal(site.banner.version, 2);
  assert.deepEqual(site.banner.stats, { share: 0, copy: 0, close: 0 });

  await pool.query(`DELETE FROM site_settings WHERE key = 'banner'`);
  await pool.query('DELETE FROM banner_events');
});

function pick({ eyebrow, headline, body }) { return { eyebrow, headline, body }; }
