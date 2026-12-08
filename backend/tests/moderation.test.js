'use strict';

// Signalements et sanctions (#360) : service, routes du joueur et de l'admin.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const supertest = require('supertest');
const { pool, query } = require('../src/db');
const { signToken } = require('../src/middleware/auth');
const { useMockRedis, closeRedis } = require('./helpers/redis');
const app = require('../src/app');
const moderation = require('../src/services/moderation');
const chat = require('../src/services/chat');

const request = supertest(app);
// Domaine email dédié au fichier (isolation des tests parallèles, cf. CLAUDE.md).
const DOMAIN = '@moderation.invalid';
const SESSION = `test-moderation-${process.pid}-${Date.now()}`;

let alice, bob, admin;
const auth = (req, u) => req.set('Authorization', `Bearer ${u.token}`);

async function cleanup() {
  await pool.query(`
    DELETE FROM games WHERE id IN (
      SELECT gp.game_id FROM game_players gp JOIN users u ON u.id = gp.user_id WHERE u.email LIKE '%' || $1)`, [DOMAIN]);
  // Signalements, sanctions et messages partent avec les comptes (CASCADE).
  await pool.query(`DELETE FROM users WHERE email LIKE '%' || $1`, [DOMAIN]);
}

async function createUser(name, isAdmin = false) {
  const { rows } = await pool.query(
    `INSERT INTO users (username, email, password_hash, email_verified, is_admin)
     VALUES ($1, $2, 'x', TRUE, $3) RETURNING id, username`,
    [name, `${name.toLowerCase()}${DOMAIN}`, isAdmin]);
  return { ...rows[0], token: signToken({ id: rows[0].id, username: name }) };
}

// Lecture seule de Redis (interlocuteur du chat, absent ici) : l'index 15 est
// partagé avec d'autres fichiers qui ne font eux aussi que lire.
before(async () => {
  useMockRedis(15);
  await cleanup();
  alice = await createUser(`ModAlice${process.pid % 1000}`);
  bob = await createUser(`ModBob${process.pid % 1000}`);
  admin = await createUser(`ModAdmin${process.pid % 1000}`, true);
});

after(async () => {
  await cleanup();
  await pool.end();
  await closeRedis();
});

const peer = () => ({ sessionId: SESSION, peerId: bob.id });

test('signalement : motif vérifié, une fois par partie, partie requise', async () => {
  await assert.rejects(moderation.createReport({ reporterId: alice.id, peer: null, reason: 'insultes' }, query),
    (e) => e.status === 409);
  await assert.rejects(moderation.createReport({ reporterId: alice.id, peer: peer(), reason: 'nimporte' }, query),
    (e) => e.status === 400);

  const { id } = await moderation.createReport(
    { reporterId: alice.id, peer: peer(), reason: 'insultes', comment: `  ${'x'.repeat(600)} ` }, query);
  assert.ok(id);
  const { rows } = await pool.query(`SELECT reported_id, length(comment) AS n FROM reports WHERE id = $1`, [id]);
  assert.equal(rows[0].reported_id, bob.id, 'la cible vient du serveur');
  assert.equal(rows[0].n, 500);

  await assert.rejects(moderation.createReport({ reporterId: alice.id, peer: peer(), reason: 'autre' }, query),
    (e) => e.status === 409 && /déjà signalé/.test(e.message));
});

test('POST /api/reports : authentification requise ; sans partie récente, 409', async () => {
  assert.equal((await request.post('/api/reports').send({ reason: 'insultes' })).status, 401);
  const res = await auth(request.post('/api/reports'), alice).send({ reason: 'insultes' });
  assert.equal(res.status, 409);
});

test('admin : liste, fiche complète (partie, conversation refusés compris, comportement), décision', async () => {
  // Partie enregistrée pour la session, et conversation.
  const g = await pool.query(`
    INSERT INTO games (mode, variant, player_count, target_score, ended_at, end_reason, session_id)
    VALUES ('online', 'classic', 2, 3, NOW(), 'abandon', $1) RETURNING id`, [SESSION]);
  await pool.query(`
    INSERT INTO game_players (game_id, user_id, seat, score, won, rating_before, rating_after)
    VALUES ($1, $2, 0, 2, TRUE, 1500, 1516), ($1, $3, 1, 1, FALSE, 1500, 1484)`, [g.rows[0].id, alice.id, bob.id]);
  await chat.record({ sessionId: SESSION, senderId: alice.id, recipientId: bob.id, body: 'Bonne partie' }, query);
  await chat.record({ sessionId: SESSION, senderId: bob.id, recipientId: alice.id, body: 'connard', refused: 'insult' }, query);

  assert.equal((await auth(request.get('/api/admin/reports'), alice)).status, 403, 'réservé à l’admin');
  const list = await auth(request.get('/api/admin/reports'), admin);
  assert.equal(list.status, 200);
  const item = list.body.reports.find(r => r.reported.id === bob.id);
  assert.ok(item);

  const sheet = await auth(request.get(`/api/admin/reports/${item.id}`), admin);
  assert.equal(sheet.status, 200);
  assert.equal(sheet.body.game.endReason, 'abandon');
  assert.equal(sheet.body.game.rated, true);
  assert.deepEqual(sheet.body.messages.map(m => [m.text, m.refused]), [['Bonne partie', null], ['connard', 'insult']]);
  assert.deepEqual(
    { games: sheet.body.record.onlineGames, abandons: sheet.body.record.abandons, refused: sheet.body.record.refusedMessages },
    { games: 1, abandons: 1, refused: 1 });

  // Décision invalide, puis coupure du chat pour 7 jours.
  const bad = await auth(request.post(`/api/admin/reports/${item.id}/decision`), admin).send({ action: 'mute', duration: '2y' });
  assert.equal(bad.status, 400);
  const ok = await auth(request.post(`/api/admin/reports/${item.id}/decision`), admin)
    .send({ action: 'mute', duration: '7d', message: 'Propos insultants.' });
  assert.equal(ok.status, 200);
  const again = await auth(request.post(`/api/admin/reports/${item.id}/decision`), admin).send({ action: 'dismiss' });
  assert.equal(again.status, 409, 'déjà traité');

  const s = await moderation.activeSanctions(bob.id, query);
  assert.equal(s.muted, true);
  assert.ok(s.mutedUntil > Date.now() + 6.9 * 24 * 3600e3);
  assert.equal(s.suspended, false);
  assert.equal((await chat.prefs(bob.id, alice.id, query)).muted, true, 'le chat refuse ses messages');

  // Vue « Sanctions en cours » du tableau de bord (#363).
  const active = await auth(request.get('/api/admin/sanctions'), admin);
  assert.equal(active.status, 200);
  const mine = active.body.sanctions.find(x => x.user.id === bob.id);
  assert.equal(mine.kind, 'mute');
  assert.equal(mine.message, 'Propos insultants.');
});

test('suspension définitive, notification au joueur, lue puis levée', async () => {
  const { id } = await moderation.createReport(
    { reporterId: alice.id, peer: { sessionId: `${SESSION}-2`, peerId: bob.id }, reason: 'abandon' }, query);
  await moderation.decide(id, { action: 'suspend', duration: 'permanent', message: 'Abandons répétés.', adminId: admin.id });

  assert.match(await moderation.suspensionMessage(bob.id, query), /suspendu du jeu en ligne définitivement/);
  assert.equal(await moderation.suspensionMessage(alice.id, query), null);

  const me = await auth(request.get('/api/users/me'), bob);
  assert.equal(me.body.moderation.suspended, true);
  assert.equal(me.body.moderation.suspendedUntil, null);
  const notice = me.body.moderation.notices.find(n => n.kind === 'suspend');
  assert.equal(notice.message, 'Abandons répétés.');

  assert.equal((await auth(request.post(`/api/users/me/sanctions/${notice.id}/seen`), bob)).status, 200);
  const me2 = await auth(request.get('/api/users/me'), bob);
  assert.ok(!me2.body.moderation.notices.some(n => n.id === notice.id), 'notification lue');

  assert.equal((await auth(request.post(`/api/admin/sanctions/${notice.id}/revoke`), admin)).status, 204);
  assert.equal(await moderation.suspensionMessage(bob.id, query), null, 'sanction levée');
  const sheet = await auth(request.get(`/api/admin/players/${bob.id}`), admin);
  assert.equal(sheet.body.record.sanctions.length, 2);
});

test('purge : les messages d’une partie signalée restent tant que le signalement est ouvert', async () => {
  const S = `${SESSION}-3`;
  for (const s of [S, `${S}-libre`]) {
    await pool.query(`
      INSERT INTO chat_messages (session_id, sender_id, recipient_id, body, created_at)
      VALUES ($1, $2, $3, 'vieux', NOW() - INTERVAL '40 days')`, [s, bob.id, alice.id]);
  }
  await moderation.createReport({ reporterId: alice.id, peer: { sessionId: S, peerId: bob.id }, reason: 'harcelement' }, query);
  await chat.purgeOldMessages(query);
  const { rows } = await pool.query(`SELECT session_id FROM chat_messages WHERE session_id LIKE $1 || '%'`, [S]);
  assert.deepEqual(rows.map(r => r.session_id), [S]);
});
