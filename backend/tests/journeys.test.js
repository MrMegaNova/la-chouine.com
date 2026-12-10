'use strict';

// Parcours des visiteurs (#368) : visite, temps passé, actions, onglet Parcours.

process.env.REDIS_URL = process.env.REDIS_URL || 'redis://mock';

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const supertest = require('supertest');

const { useMockRedis, closeRedis } = require('./helpers/redis');
const { pool, query } = require('../src/db');
const app = require('../src/app');
const siteEvents = require('../src/services/siteEvents');
const { abandonMoment } = require('../src/services/journeys');
const { signToken } = require('../src/middleware/auth');

const request = supertest(app);

// Domaine et chemins propres au fichier : les tests tournent en parallèle sur la même base.
const DOMAIN = '@journeys.invalid';
const PAGE = `/test-journeys-${process.pid}`;
const SRC = `parcours${process.pid}`;
const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0';

const newVisitId = () => crypto.randomBytes(8).toString('hex');

async function cleanup() {
  await pool.query(`DELETE FROM site_events WHERE path LIKE $1`, [`${PAGE}%`]);
  await pool.query(`DELETE FROM visits WHERE path LIKE $1`, [`${PAGE}%`]);
  await pool.query(`DELETE FROM users WHERE email LIKE '%' || $1`, [DOMAIN]);
}

let n = 0;
async function createUser({ admin = false } = {}) {
  const username = `jrn_${process.pid}_${++n}`;
  const { rows } = await pool.query(
    `INSERT INTO users (username, email, password_hash, email_verified, is_admin)
     VALUES ($1, $2, 'x', TRUE, $3) RETURNING id, username`,
    [username, `${username}${DOMAIN}`, admin]
  );
  return { ...rows[0], token: signToken({ id: rows[0].id, username }) };
}

const ip = '198.51.100.40';
const page = (visitId, seq, path, extra = {}) => request.post('/api/visits')
  .set('User-Agent', BROWSER).set('X-Forwarded-For', ip)
  .send({ path, visitId, seq, ...extra });
const leave = (visitId, seq, durationMs, ua = BROWSER) => request.post('/api/visits/leave')
  .set('User-Agent', ua).send({ visitId, seq, durationMs });
const event = (visitId, name, props, path = PAGE, ua = BROWSER) => request.post('/api/visits/events')
  .set('User-Agent', ua).set('X-Forwarded-For', ip)
  .send({ visitId, path, name, props });

before(() => useMockRedis(15)); // lecture seule, index partagé (voir CLAUDE.md)
beforeEach(cleanup);
after(async () => {
  await cleanup();
  await pool.end();
  await closeRedis();
});

// ─── Liste fermée des événements ──────────────────────────────────────────────

test('un événement inconnu est refusé, ses propriétés sont filtrées', () => {
  assert.equal(siteEvents.cleanEvent('inconnu', {}), null);
  assert.equal(siteEvents.cleanEvent('__proto__', {}), null);
  assert.equal(siteEvents.cleanEvent(42, {}), null);
  assert.deepEqual(
    siteEvents.cleanEvent('game_start', { mode: 'ai', variant: 'classic', players: 2, rated: false, difficulty: 'easy', pseudo: 'x' }),
    { name: 'game_start', props: { mode: 'ai', variant: 'classic', players: 2, rated: false, difficulty: 'easy' } });
  assert.deepEqual(siteEvents.cleanEvent('game_end', { difficulty: 'impossible' }).props, {});
  assert.deepEqual(
    siteEvents.cleanEvent('game_abandon', { mode: 'pirate', hand: 1.5, phase: 'draw', how: 'quit', elapsedS: -3 }),
    { name: 'game_abandon', props: { phase: 'draw', how: 'quit' } });
  assert.deepEqual(siteEvents.cleanEvent('signup_start', ['a']), { name: 'signup_start', props: {} });
  assert.deepEqual(
    siteEvents.cleanEvent('js_error', { message: `  Erreur\n\tligne 2${'x'.repeat(300)}` }).props.message.length, 160);
  assert.match(siteEvents.cleanEvent('js_error', { message: 'a\nb' }).props.message, /^a b$/);
});

test('moment de l’abandon : coupe, puis numéro de main', () => {
  assert.equal(abandonMoment('cut', 0), 'Coupe');
  assert.equal(abandonMoment('cutReveal', 0), 'Coupe');
  assert.equal(abandonMoment('draw', 1), 'Main 1');
  assert.equal(abandonMoment('final', 3), 'Main 3');
  assert.equal(abandonMoment('draw', 7), 'Main 4 et +');
  assert.equal(abandonMoment(undefined, null), 'Coupe');
});

// ─── Ingestion ────────────────────────────────────────────────────────────────

test('page vue avec visite et rang, puis temps passé (le plus grand est gardé)', async () => {
  const id = newVisitId();
  assert.equal((await page(id, 0, PAGE)).status, 204);
  assert.equal((await page('pas-un-id', 1, `${PAGE}/b`)).status, 204);

  assert.equal((await leave(id, 0, 12_345.6)).status, 204);
  await leave(id, 0, 5_000); // onglet rouvert puis masqué : valeur plus petite ignorée
  await leave(id, 0, 99 * 3600 * 1000 * -1);
  await leave(id, 0, 'beaucoup');
  await leave(id, 0, 1e6, 'Googlebot/2.1');

  const { rows } = await pool.query(
    `SELECT path, visit_id, seq, duration_ms FROM visits WHERE path LIKE $1 ORDER BY path`, [`${PAGE}%`]);
  assert.deepEqual(rows, [
    { path: PAGE, visit_id: id, seq: 0, duration_ms: 12_346 },
    { path: `${PAGE}/b`, visit_id: null, seq: null, duration_ms: null },
  ]);
});

test('le temps passé est plafonné, et ne touche pas une page de la veille', async () => {
  const id = newVisitId();
  await page(id, 0, PAGE);
  await page(id, 1, `${PAGE}/ancienne`);
  await pool.query(`UPDATE visits SET created_at = NOW() - INTERVAL '2 days' WHERE path = $1`, [`${PAGE}/ancienne`]);
  await leave(id, 0, 48 * 3600 * 1000);
  await leave(id, 1, 1000);
  const { rows } = await pool.query(
    `SELECT seq, duration_ms FROM visits WHERE visit_id = $1 ORDER BY seq`, [id]);
  assert.deepEqual(rows, [{ seq: 0, duration_ms: 6 * 3600 * 1000 }, { seq: 1, duration_ms: null }]);
});

test('événements : liste fermée, robots ignorés, compte relié', async () => {
  const user = await createUser();
  const id = newVisitId();
  assert.equal((await event(id, 'game_start', { mode: 'ai', variant: 'mondoubleau', players: 2, email: 'x@y.z' })).status, 204);
  assert.equal((await event(id, 'pirate', { a: 1 })).status, 204);
  assert.equal((await event(id, 'game_end', { mode: 'ai' }, PAGE, 'curl/8.0')).status, 204);
  await request.post('/api/visits/events').set('User-Agent', BROWSER).set('Authorization', `Bearer ${user.token}`)
    .send({ visitId: 'nope', path: `${PAGE}?x=1`, name: 'signup_done', props: { method: 'google' } });

  const { rows } = await pool.query(
    `SELECT name, props, visit_id, path, device, user_id FROM site_events WHERE path LIKE $1 ORDER BY id`, [`${PAGE}%`]);
  assert.deepEqual(rows, [
    { name: 'game_start', props: { mode: 'ai', variant: 'mondoubleau', players: 2 }, visit_id: id, path: PAGE, device: 'desktop', user_id: null },
    { name: 'signup_done', props: { method: 'google' }, visit_id: null, path: PAGE, device: 'desktop', user_id: user.id },
  ]);
});

test('les événements de plus de 13 mois sont effacés', async () => {
  await event(newVisitId(), 'rules_open', { where: 'page' });
  await event(newVisitId(), 'rules_open', { where: 'game' }, `${PAGE}/vieux`);
  await pool.query(`UPDATE site_events SET created_at = NOW() - INTERVAL '400 days' WHERE path = $1`, [`${PAGE}/vieux`]);
  assert.ok((await siteEvents.purgeOldEvents(query)) >= 1);
  const { rows } = await pool.query(`SELECT path FROM site_events WHERE path LIKE $1`, [`${PAGE}%`]);
  assert.deepEqual(rows, [{ path: PAGE }]);
});

// ─── Onglet Parcours ──────────────────────────────────────────────────────────

test('l’onglet Parcours est réservé aux administrateurs', async () => {
  const player = await createUser();
  assert.equal((await request.get('/api/admin/stats/journeys')).status, 401);
  const res = await request.get('/api/admin/stats/journeys').set('Authorization', `Bearer ${player.token}`);
  assert.equal(res.status, 403);
  assert.equal(res.body.funnel, undefined);
});

test('parcours : rebond, sorties, temps passé, origine et entonnoir', async () => {
  const admin = await createUser({ admin: true });

  // A : arrive par la campagne, une page, rien d'autre → rebond.
  const a = newVisitId();
  await page(a, 0, PAGE, { source: SRC });
  // B : deux pages, lance et finit une partie contre l'ordinateur, puis en relance une.
  const b = newVisitId();
  await page(b, 0, PAGE, { source: SRC });
  await page(b, 1, `${PAGE}/jouer`);
  await leave(b, 1, 90_000);
  await event(b, 'game_start', { mode: 'ai', variant: 'classic', players: 2, difficulty: 'easy' }, `${PAGE}/jouer`);
  await event(b, 'game_end', { mode: 'ai', variant: 'classic', result: 'win', hands: 3 }, `${PAGE}/jouer`);
  await event(b, 'game_start', { mode: 'ai', variant: 'classic', players: 2 }, `${PAGE}/jouer`);
  await event(b, 'game_abandon', { mode: 'ai', variant: 'classic', hand: 2, phase: 'draw', how: 'leave', elapsedS: 200 }, `${PAGE}/jouer`);
  // C : une seule page mais une action (inscription, partie en ligne) → pas un rebond.
  const c = newVisitId();
  await page(c, 0, PAGE, { source: SRC });
  await event(c, 'signup_done', { method: 'email' });
  await event(c, 'game_start', { mode: 'online', variant: 'classic', players: 2, rated: true });
  await event(c, 'queue_join', { variant: 'classic' });
  await event(c, 'queue_leave', { variant: 'classic', waitedS: 75, how: 'cancel' });

  const res = await request.get('/api/admin/stats/journeys?days=7').set('Authorization', `Bearer ${admin.token}`);
  assert.equal(res.status, 200);
  const body = res.body;
  assert.equal(body.days, 7);
  assert.equal(body.eventRetentionDays, 395);

  // Origine propre au fichier : chiffres exacts.
  const origin = body.origins.find(o => o.label === `« ${SRC} »`);
  assert.deepEqual(origin, { label: `« ${SRC} »`, visits: 3, bounces: 1, played: 2, signups: 1 });

  // Pages propres au fichier : sorties et temps passé exacts.
  const jouer = body.exits.find(e => e.label === `${PAGE}/jouer`);
  if (jouer) assert.deepEqual(jouer, { label: `${PAGE}/jouer`, exits: 1, views: 1 });
  const time = body.pageTimes.find(p => p.label === `${PAGE}/jouer`);
  if (time) assert.deepEqual(time, { label: `${PAGE}/jouer`, views: 1, medianMs: 90_000 });

  // Totaux globaux (d'autres fichiers écrivent en même temps) : au moins nos visites.
  assert.ok(body.totals.visits >= 3 && body.totals.tracked >= 3 && body.totals.bounces >= 1);
  assert.ok(body.funnel.visits >= 3);
  assert.ok(body.funnel.played >= 2 && body.funnel.finished >= 1 && body.funnel.replayed >= 1);
  assert.ok(body.funnel.signup >= 1 && body.funnel.online >= 1);
  assert.ok(body.devices.some(d => d.label === 'desktop' && d.visits >= 3));

  const ai = body.events.games.filter(g => g.mode === 'ai');
  const sum = (k) => ai.reduce((n, g) => n + g[k], 0);
  assert.ok(sum('started') >= 2 && sum('finished') >= 1 && sum('left') >= 1);
  assert.ok(ai.find(g => g.difficulty === 'easy')?.started >= 1);
  assert.ok(body.events.abandonMoments.find(m => m.label === 'Main 2').count >= 1);
  assert.deepEqual(body.events.abandonMoments.map(m => m.label), ['Coupe', 'Main 1', 'Main 2', 'Main 3', 'Main 4 et +']);
  assert.ok(body.events.queue.joins >= 1 && body.events.queue.left >= 1);
  assert.ok(body.events.queue.leftWaits.find(w => w.label === '1 à 2 min').count >= 1);
  assert.ok(body.events.signups.done.some(s => s.label === 'email' && s.count >= 1));
});
