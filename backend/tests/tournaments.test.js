'use strict';

// Tournois en ligne (#345) : barème, inscriptions, points enregistrés avec le
// match, clôture (badge, tournoi suivant), rappels, routes publiques et
// d'administration.

process.env.REDIS_URL = process.env.REDIS_URL || 'redis://mock';

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const supertest = require('supertest');

const { useMockRedis, closeRedis } = require('./helpers/redis');
const { pool } = require('../src/db');
const app = require('../src/app');
const t = require('../src/services/tournaments');
const { recordMatch } = require('../src/services/matchRecorder');
const { signToken } = require('../src/middleware/auth');

const request = supertest(app);

// Domaine et titres propres au fichier : les tests tournent en parallèle sur la même base.
const DOMAIN = '@tournaments.invalid';
const TITLE = `Test tournoi ${process.pid}`;
const MIN = 60_000;

async function cleanup() {
  await pool.query(
    `DELETE FROM games WHERE id IN (
       SELECT gp.game_id FROM game_players gp JOIN users u ON u.id = gp.user_id WHERE u.email LIKE '%' || $1)`, [DOMAIN]);
  // La file des annonces vise TOUS les joueurs, ceux des autres fichiers aussi :
  // leurs nettoyages suppriment en même temps des lignes de cette file, dans un
  // autre ordre. On vide d'abord la file de nos tournois, et on rejoue une
  // suppression interrompue par un verrou mortel (40P01).
  await retryOnDeadlock(() => pool.query(`
    DELETE FROM tournament_announcement_outbox
    WHERE tournament_id IN (SELECT id FROM tournaments WHERE title LIKE $1 || '%')`, [TITLE]));
  await retryOnDeadlock(() => pool.query(`DELETE FROM tournaments WHERE title LIKE $1 || '%'`, [TITLE]));
  await retryOnDeadlock(() => pool.query(`DELETE FROM users WHERE email LIKE '%' || $1`, [DOMAIN]));
}

async function retryOnDeadlock(fn, tries = 5) {
  for (let i = 1; ; i++) {
    try { return await fn(); }
    catch (err) { if (err.code !== '40P01' || i >= tries) throw err; }
  }
}

let seq = 0;
async function createUser({ admin = false, verified = true, emails = true, announcements = true } = {}) {
  const username = `trn_${process.pid}_${++seq}`;
  const { rows } = await pool.query(
    `INSERT INTO users (username, email, password_hash, email_verified, is_admin, tournament_emails, tournament_announcements)
     VALUES ($1, $2, 'x', $3, $4, $5, $6) RETURNING id, username, email`,
    [username, `${username}${DOMAIN}`, verified, admin, emails, announcements]);
  return { ...rows[0], token: signToken({ id: rows[0].id, username }) };
}

/** Tournoi commençant dans `startInMin` minutes (négatif : déjà commencé). */
async function createTournament({ startInMin = 60, durationMin = 60, weekly = false, variant = 'classic', status = 'scheduled', suffix = '' } = {}) {
  const { rows } = await pool.query(`
    INSERT INTO tournaments (title, variant, starts_at, duration_min, weekly, status)
    VALUES ($1, $2, NOW() + $3 * INTERVAL '1 minute', $4, $5, $6) RETURNING id`,
  [`${TITLE}${suffix}`, variant, startInMin, durationMin, weekly, status]);
  return rows[0].id;
}

const match = (a, b, { tournamentId, aChouine = false, minutes = 5 } = {}) => recordMatch({
  variant: 'classic', target: 3, rated: true, tournamentId, endReason: 'normal',
  startedAt: Date.now() - minutes * MIN,
  players: [
    { userId: a.id, name: a.username, seat: 0, score: 3, won: true, facts: { chouine: aChouine } },
    { userId: b.id, name: b.username, seat: 1, score: 1, won: false, facts: { chouine: false } },
  ],
});

const auth = (req, u) => req.set('Authorization', `Bearer ${u.token}`);

// Lecture seule de Redis : l'index 15 est partagé avec d'autres fichiers qui ne font que lire.
before(() => { useMockRedis(15); });
beforeEach(cleanup);
after(async () => { await cleanup(); await pool.end(); await closeRedis(); });

// ─── Règles (pur) ─────────────────────────────────────────────────────────────

test('barème : victoire 2, défaite 0, chouine +1', () => {
  assert.equal(t.pointsFor({ won: true, chouine: false }), 2);
  assert.equal(t.pointsFor({ won: true, chouine: true }), 3);
  assert.equal(t.pointsFor({ won: false, chouine: true }), 1);
  assert.equal(t.pointsFor({ won: false, chouine: false }), 0);
});

test('classement : points, victoires, moins de parties, chouines, pseudo', () => {
  const rows = [
    { username: 'e', points: 4, wins: 2, games: 4, chouines: 0 },
    { username: 'd', points: 4, wins: 2, games: 3, chouines: 0 },
    { username: 'c', points: 4, wins: 1, games: 2, chouines: 2 },
    { username: 'b', points: 6, wins: 3, games: 5, chouines: 0 },
    { username: 'a', points: 4, wins: 2, games: 3, chouines: 0 },
  ];
  assert.deepEqual([...rows].sort(t.compareStanding).map(r => r.username), ['b', 'a', 'd', 'e', 'c']);
});

test('phase d’un tournoi selon l’heure', () => {
  const start = Date.parse('2026-12-06T16:00:00Z');
  const base = { status: 'scheduled', startsAt: new Date(start).toISOString(), durationMin: 90 };
  assert.equal(t.phaseOf(base, start - 1), 'upcoming');
  assert.equal(t.phaseOf(base, start), 'running');
  assert.equal(t.phaseOf(base, start + 90 * MIN - 1), 'running');
  assert.equal(t.phaseOf(base, start + 90 * MIN), 'closing');
  assert.equal(t.phaseOf({ ...base, status: 'finished' }, start), 'finished');
  assert.equal(t.phaseOf({ ...base, status: 'cancelled' }, start), 'cancelled');
});

test('tournoi hebdomadaire suivant : une semaine plus tard, toujours dans le futur', () => {
  const start = Date.parse('2026-11-29T16:00:00Z');
  assert.equal(t.nextWeeklyStart(start, start + 2 * 60 * MIN).toISOString(), '2026-12-06T16:00:00.000Z');
  // Serveur arrêté trois semaines : on saute les dates passées.
  assert.equal(t.nextWeeklyStart(start, Date.parse('2026-12-20T17:00:00Z')).toISOString(), '2026-12-27T16:00:00.000Z');
});

test('saisie d’un tournoi validée', () => {
  const now = Date.parse('2026-12-01T10:00:00Z');
  const ok = { title: '  Tournoi   du dimanche ', variant: 'classic', startsAt: '2026-12-06T16:00:00Z', durationMin: 90, weekly: true };
  assert.deepEqual(t.validateInput(ok, now).value,
    { title: 'Tournoi du dimanche', variant: 'classic', startsAt: new Date('2026-12-06T16:00:00Z'), durationMin: 90, weekly: true });
  assert.match(t.validateInput({ ...ok, title: 'ab' }, now).error, /titre/);
  assert.match(t.validateInput({ ...ok, variant: 'belote' }, now).error, /Variante/);
  assert.match(t.validateInput({ ...ok, startsAt: 'demain' }, now).error, /Date/);
  assert.match(t.validateInput({ ...ok, startsAt: '2026-11-30T10:00:00Z' }, now).error, /futur/);
  assert.match(t.validateInput({ ...ok, durationMin: 10 }, now).error, /durée/);
  assert.match(t.validateInput({ ...ok, durationMin: 60.5 }, now).error, /durée/);
  assert.match(t.validateInput(null, now).error, /titre/);
});

// ─── Administration ───────────────────────────────────────────────────────────

test('administration : réservée, création, modification, annulation', async () => {
  const [player, admin] = [await createUser(), await createUser({ admin: true })];
  const body = { title: `${TITLE} admin`, variant: 'mondoubleau', startsAt: new Date(Date.now() + 120 * MIN).toISOString(), durationMin: 90, weekly: true };
  assert.equal((await request.post('/api/admin/tournaments').send(body)).status, 401);
  assert.equal((await auth(request.post('/api/admin/tournaments'), player).send(body)).status, 403);
  assert.equal((await auth(request.post('/api/admin/tournaments'), admin).send({ ...body, durationMin: 5 })).status, 422);

  const created = await auth(request.post('/api/admin/tournaments'), admin).send(body);
  assert.equal(created.status, 201);
  const id = created.body.id;

  const list = await auth(request.get('/api/admin/tournaments'), admin);
  const mine = list.body.tournaments.find(x => x.id === id);
  assert.deepEqual([mine.variant, mine.durationMin, mine.weekly, mine.phase], ['mondoubleau', 90, true, 'upcoming']);

  const put = await auth(request.put(`/api/admin/tournaments/${id}`), admin).send({ ...body, durationMin: 60, weekly: false });
  assert.equal(put.status, 204);
  const after = await auth(request.get('/api/admin/tournaments'), admin);
  assert.equal(after.body.tournaments.find(x => x.id === id).durationMin, 60);

  assert.equal((await auth(request.post(`/api/admin/tournaments/${id}/cancel`), admin)).status, 204);
  assert.equal((await auth(request.post(`/api/admin/tournaments/${id}/cancel`), admin)).status, 409);
  assert.equal((await auth(request.put(`/api/admin/tournaments/${id}`), admin).send(body)).status, 409);

  // Un tournoi commencé ne se modifie plus.
  const running = await createTournament({ startInMin: -5 });
  assert.equal((await auth(request.put(`/api/admin/tournaments/${running}`), admin).send(body)).status, 409);
  assert.equal((await auth(request.post('/api/admin/tournaments/pas-un-id/cancel'), admin)).status, 404);
});

// ─── Lecture publique et inscriptions ─────────────────────────────────────────

test('inscription : avant et pendant le tournoi ; désinscription avant seulement', async () => {
  const u = await createUser();
  const upcoming = await createTournament({ startInMin: 30 });
  const running = await createTournament({ startInMin: -10 });
  const finished = await createTournament({ startInMin: -200, status: 'finished' });

  const reg = (id) => auth(request.post(`/api/tournaments/${id}/registration`), u);
  const unreg = (id) => auth(request.delete(`/api/tournaments/${id}/registration`), u);
  assert.equal((await request.post(`/api/tournaments/${upcoming}/registration`)).status, 401);
  assert.equal((await reg(upcoming)).status, 204);
  assert.equal((await reg(upcoming)).status, 204, 'déjà inscrit : sans effet');
  assert.equal((await reg(running)).status, 204);
  assert.equal((await reg(finished)).status, 409);
  assert.equal((await reg('00000000-0000-4000-8000-000000000000')).status, 404);

  assert.equal((await unreg(running)).status, 409);
  assert.equal((await unreg(upcoming)).status, 204);

  // Liste publique : sans session, pas de drapeau d'inscription.
  const anon = await request.get('/api/tournaments');
  assert.equal(anon.status, 200);
  assert.deepEqual(anon.body.points, { win: 2, loss: 0, chouine: 1 });
  const mineAnon = anon.body.open.filter(x => [upcoming, running].includes(x.id));
  assert.deepEqual(mineAnon.map(x => [x.phase, x.registered]).sort(), [['running', false], ['upcoming', false]]);
  assert.ok(!anon.body.open.some(x => x.id === finished));

  const logged = await auth(request.get('/api/tournaments'), u);
  assert.equal(logged.body.open.find(x => x.id === running).registered, true);
  assert.equal(logged.body.open.find(x => x.id === upcoming).registered, false);

  const detail = await auth(request.get(`/api/tournaments/${running}`), u);
  assert.equal(detail.body.tournament.registered, true);
  assert.deepEqual(detail.body.tournament.standings.map(s => [s.username, s.points]), [[u.username, 0]]);
  assert.equal(detail.body.tournament.standings[0].email, undefined);
  assert.equal((await request.get('/api/tournaments/pas-un-id')).status, 404);
});

test('entrée dans la file : tournoi en cours seulement, inscription au passage', async () => {
  const u = await createUser();
  const upcoming = await createTournament({ startInMin: 30 });
  const running = await createTournament({ startInMin: -10, variant: 'mondoubleau' });
  const over = await createTournament({ startInMin: -120, durationMin: 60 });

  assert.match((await t.joinable(upcoming, u.id)).error, /pas encore commencé/);
  assert.match((await t.joinable(over, u.id)).error, /terminé/);
  assert.match((await t.joinable('nimporte', u.id)).error, /introuvable/);
  const ok = await t.joinable(running, u.id);
  assert.equal(ok.tournament.variant, 'mondoubleau');
  assert.equal((await t.get(running, { userId: u.id })).registered, true);
});

// ─── Points, clôture, rappels ─────────────────────────────────────────────────

test('une partie de tournoi rapporte des points et compte pour l’Elo', async () => {
  const [a, b] = [await createUser(), await createUser()];
  const id = await createTournament({ startInMin: -10 });
  const r1 = await match(a, b, { tournamentId: id, aChouine: true });
  assert.ok(r1.ratings, 'partie classée');
  await match(b, a, { tournamentId: id });
  await match(a, b); // hors tournoi : ne compte pas

  const { rows } = await pool.query(`SELECT COUNT(*)::int AS n FROM games WHERE tournament_id = $1`, [id]);
  assert.equal(rows[0].n, 2);
  const s = (await t.get(id)).standings;
  assert.deepEqual(s.map(x => [x.username, x.points, x.games, x.wins, x.chouines]),
    [[a.username, 3, 2, 1, 1], [b.username, 2, 2, 1, 0]]);
  assert.deepEqual(s.map(x => x.rank), [1, 2]);

  // Badge de participation pour les deux joueurs, pas pour un simple inscrit.
  const idle = await createUser();
  await t.register(id, idle.id);
  const badges = await pool.query(
    `SELECT user_id FROM user_achievements WHERE code = 'participant-tournoi' AND user_id = ANY($1::uuid[])`, [[a.id, b.id, idle.id]]);
  assert.deepEqual(badges.rows.map(r => r.user_id).sort(), [a.id, b.id].sort());
});

test('clôture : attend la fin des parties, badge au vainqueur, tournoi suivant', async () => {
  const [a, b] = [await createUser(), await createUser()];
  const id = await createTournament({ startInMin: -70, durationMin: 60, weekly: true });
  await match(a, b, { tournamentId: id });

  // Une partie du tournoi est en cours : la clôture attend.
  assert.deepEqual(await t.finalizeDue({ activeTournamentIds: new Set([id]) }), []);
  // ... au plus une heure après la fin.
  const later = Date.now() + t.CLOSE_GRACE_MS;
  const closed = await t.finalizeDue({ activeTournamentIds: new Set([id]), now: later });
  assert.ok(closed.includes(id));
  assert.deepEqual(await t.finalizeDue({ now: later }), [], 'clôture faite une seule fois');

  const tr = await t.get(id);
  assert.equal(tr.phase, 'finished');
  const badge = await pool.query(`SELECT 1 FROM user_achievements WHERE user_id = $1 AND code = 'vainqueur-tournoi'`, [a.id]);
  assert.equal(badge.rowCount, 1);
  const loser = await pool.query(`SELECT 1 FROM user_achievements WHERE user_id = $1 AND code = 'vainqueur-tournoi'`, [b.id]);
  assert.equal(loser.rowCount, 0);

  const next = await pool.query(
    `SELECT starts_at, duration_min, weekly FROM tournaments WHERE title = $1 AND status = 'scheduled'`, [TITLE]);
  assert.equal(next.rowCount, 1);
  assert.ok(new Date(next.rows[0].starts_at) > new Date(later), 'dans le futur');
  assert.deepEqual([next.rows[0].duration_min, next.rows[0].weekly], [60, true]);

  // Podium public du tournoi clos.
  const list = await request.get('/api/tournaments');
  const past = list.body.past.find(x => x.id === id);
  assert.deepEqual(past.podium.map(p => p.username), [a.username, b.username]);
});

test('clôture sans partie jouée : pas de badge', async () => {
  const u = await createUser();
  const id = await createTournament({ startInMin: -70, durationMin: 60 });
  await pool.query(`INSERT INTO tournament_players (tournament_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [id, u.id]);
  assert.ok((await t.finalizeDue()).includes(id));
  const badge = await pool.query(`SELECT 1 FROM user_achievements WHERE user_id = $1 AND code = 'vainqueur-tournoi'`, [u.id]);
  assert.equal(badge.rowCount, 0);
});

test('rappel par email : une heure avant, une seule fois, aux inscrits qui l’acceptent', async () => {
  const [yes, off, unverified, other] = [
    await createUser(), await createUser({ emails: false }), await createUser({ verified: false }), await createUser()];
  const soon = await createTournament({ startInMin: 30, suffix: ' bientôt' });
  const later = await createTournament({ startInMin: 180 });
  for (const u of [yes, off, unverified]) await t.register(soon, u.id);
  await t.register(later, other.id);

  const sent = [];
  const send = async (to, username, tournament) => { sent.push({ to, username, id: tournament.id, title: tournament.title }); };
  assert.equal(await t.sendReminders({ send }), 1);
  assert.deepEqual(sent, [{ to: yes.email, username: yes.username, id: soon, title: `${TITLE} bientôt` }]);
  assert.equal(await t.sendReminders({ send }), 0, 'déjà envoyé');
});

test('annonce par email : chaque nouveau tournoi, une seule fois, à tous ceux qui l’acceptent', async () => {
  const [yes, off, unverified, remindersOff] = [
    await createUser(), await createUser({ announcements: false }), await createUser({ verified: false }),
    await createUser({ emails: false })];
  const upcoming = await createTournament({ startInMin: 3 * 24 * 60, suffix: ' annoncé' });
  const started = await createTournament({ startInMin: -10, suffix: ' commencé' });
  const cancelled = await createTournament({ startInMin: 120, status: 'cancelled', suffix: ' annulé' });

  // La base est partagée : on ne regarde que les destinataires et tournois de ce fichier.
  const sent = [];
  const send = async (to, username, tournament) => {
    if (to.endsWith(DOMAIN) && tournament.title.startsWith(TITLE)) sent.push({ to, id: tournament.id });
  };
  // Quota large : la base partagée compte les joueurs des autres fichiers.
  await t.sendAnnouncements({ send, perHour: 100_000 });
  const forUpcoming = sent.filter(s => s.id === upcoming).map(s => s.to);
  assert.ok(forUpcoming.includes(yes.email));
  assert.ok(forUpcoming.includes(remindersOff.email), 'annonces et rappels sont deux préférences distinctes');
  assert.ok(!forUpcoming.includes(off.email));
  assert.ok(!forUpcoming.includes(unverified.email));
  assert.ok(!sent.some(s => s.id === started || s.id === cancelled), 'ni commencé, ni annulé');

  sent.length = 0;
  await t.sendAnnouncements({ send, perHour: 100_000 });
  assert.ok(!sent.some(s => s.id === upcoming), 'déjà annoncé');
});

/** Ne garde en file que les annonces destinées aux joueurs donnés. */
async function keepOutboxFor(users) {
  await pool.query(`DELETE FROM tournament_announcement_outbox WHERE NOT (user_id = ANY($1::uuid[]))`,
    [users.map(u => u.id)]);
}

test('annonces étalées : au plus `perHour` sur une heure glissante, les autres attendent', async () => {
  await pool.query(`DELETE FROM tournament_announcement_outbox`);
  const users = [await createUser(), await createUser(), await createUser()];
  await createTournament({ startInMin: 3 * 24 * 60, suffix: ' quota' });
  await t.queueAnnouncements();
  await keepOutboxFor(users);

  const sent = [];
  const send = async (to) => { sent.push(to); };
  assert.equal(await t.sendAnnouncements({ send, perHour: 2 }), 2);
  assert.equal(await t.sendAnnouncements({ send, perHour: 2 }), 0, 'quota de l’heure atteint');
  assert.equal(await t.sendAnnouncements({ send, perHour: 2, now: Date.now() + 61 * MIN }), 1, 'une heure plus tard');
  assert.deepEqual([...sent].sort(), users.map(u => u.email).sort(), 'chacun une fois');
});

test('annonces étalées : un envoi échoué repart un quart d’heure plus tard, trois tentatives au plus', async () => {
  await pool.query(`DELETE FROM tournament_announcement_outbox`);
  const u = await createUser();
  await createTournament({ startInMin: 3 * 24 * 60, suffix: ' échec' });
  await t.queueAnnouncements();
  await keepOutboxFor([u]);

  const fail = async () => { throw new Error('SMTP refusé'); };
  const errors = [];
  const log = (err) => errors.push(err.message);
  let now = Date.now();
  assert.equal(await t.sendAnnouncements({ send: fail, log, perHour: 100, now }), 0);
  assert.equal(await t.sendAnnouncements({ send: fail, log, perHour: 100, now: now + 5 * MIN }), 0);
  assert.equal(errors.length, 1, 'pas de nouvel essai avant un quart d’heure');
  now += 16 * MIN;
  await t.sendAnnouncements({ send: fail, log, perHour: 100, now });
  now += 16 * MIN;
  await t.sendAnnouncements({ send: fail, log, perHour: 100, now });
  now += 16 * MIN;
  await t.sendAnnouncements({ send: fail, log, perHour: 100, now });
  assert.equal(errors.length, 3, 'abandon après trois tentatives');
});

test('annonces étalées : un joueur qui désactive les annonces sort de la file', async () => {
  await pool.query(`DELETE FROM tournament_announcement_outbox`);
  const [stays, leaves] = [await createUser(), await createUser()];
  await createTournament({ startInMin: 3 * 24 * 60, suffix: ' désinscrit' });
  await t.queueAnnouncements();
  await keepOutboxFor([stays, leaves]);
  await pool.query(`UPDATE users SET tournament_announcements = FALSE WHERE id = $1`, [leaves.id]);

  const sent = [];
  await t.sendAnnouncements({ send: async (to) => { sent.push(to); }, perHour: 100 });
  assert.deepEqual(sent, [stays.email]);
});

test('clôture d’un hebdomadaire : l’édition suivante est annoncée', async () => {
  const u = await createUser();
  const id = await createTournament({ startInMin: -70, durationMin: 60, weekly: true, suffix: ' hebdo annonce' });
  await pool.query(`UPDATE tournaments SET announced_at = NOW() WHERE id = $1`, [id]);
  const sent = [];
  const send = async (to, username, tournament) => {
    if (to === u.email && tournament.title === `${TITLE} hebdo annonce`) sent.push(tournament.id);
  };
  await t.tick({ sendAnnouncement: send, perHour: 100_000 });
  // L'envoi n'est pas attendu par la tâche : on lui laisse le temps de partir.
  for (let i = 0; i < 50 && !sent.length; i++) await new Promise(r => setTimeout(r, 20));
  const next = await pool.query(
    `SELECT id FROM tournaments WHERE title = $1 AND status = 'scheduled'`, [`${TITLE} hebdo annonce`]);
  assert.equal(next.rowCount, 1);
  assert.deepEqual(sent, [next.rows[0].id]);
});

test('tâche périodique : ferme la file des tournois qui ne sont plus en cours', async () => {
  const running = await createTournament({ startInMin: -10 });
  const cancelled = await createTournament({ startInMin: -10, status: 'cancelled' });
  const toClose = await t.tick({ queuedTournamentIds: [running, cancelled], sendAnnouncement: async () => {}, perHour: 100_000 });
  assert.ok(toClose.includes(cancelled));
  assert.ok(!toClose.includes(running));
});

// ─── Préférence ───────────────────────────────────────────────────────────────

test('préférence : rappels de tournoi désactivables', async () => {
  const u = await createUser();
  assert.equal((await auth(request.get('/api/users/me'), u)).body.tournamentEmails, true);
  assert.equal((await auth(request.put('/api/users/me/preferences'), u).send({ tournamentEmails: 'non' })).status, 422);
  const res = await auth(request.put('/api/users/me/preferences'), u).send({ tournamentEmails: false });
  assert.deepEqual(res.body, { tournamentEmails: false, tournamentAnnouncements: true, chatEnabled: true });
  assert.equal((await auth(request.get('/api/users/me'), u)).body.tournamentEmails, false);
});

test('préférence : annonces de tournoi activées par défaut, désactivables à part des rappels', async () => {
  const u = await createUser();
  const me = (await auth(request.get('/api/users/me'), u)).body;
  assert.equal(me.tournamentAnnouncements, true);
  assert.equal((await auth(request.put('/api/users/me/preferences'), u).send({})).status, 422);
  assert.equal((await auth(request.put('/api/users/me/preferences'), u)
    .send({ tournamentAnnouncements: false, tournamentEmails: 'oui' })).status, 422, 'tout ou rien');
  const res = await auth(request.put('/api/users/me/preferences'), u).send({ tournamentAnnouncements: false });
  assert.deepEqual(res.body, { tournamentEmails: true, tournamentAnnouncements: false, chatEnabled: true });
  const after = (await auth(request.get('/api/users/me'), u)).body;
  assert.equal(after.tournamentAnnouncements, false);
  assert.equal(after.tournamentEmails, true);
});
