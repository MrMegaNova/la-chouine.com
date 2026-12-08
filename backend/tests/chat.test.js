'use strict';

// Chat en partie (#360) : persistance, historique, purge, préférence du profil.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const supertest = require('supertest');
const { pool, query } = require('../src/db');
const { signToken } = require('../src/middleware/auth');
const app = require('../src/app');
const chat = require('../src/services/chat');

const request = supertest(app);
// Domaine email dédié au fichier (isolation des tests parallèles, cf. CLAUDE.md).
const DOMAIN = '@chat.invalid';
const SESSION = `test-chat-${Date.now()}`;

let alice, bob, carl;

async function cleanup() {
  // Les messages partent avec les comptes (ON DELETE CASCADE).
  await pool.query(`DELETE FROM users WHERE email LIKE '%' || $1`, [DOMAIN]);
}

before(async () => {
  await cleanup();
  const ins = async (name) => (await pool.query(
    `INSERT INTO users (username, email, password_hash, email_verified)
     VALUES ($1, $2, 'x', TRUE) RETURNING id, username`,
    [name, `${name.toLowerCase()}${DOMAIN}`])).rows[0];
  [alice, bob, carl] = [await ins('ChatAlice'), await ins('ChatBob'), await ins('ChatCarl')];
});

after(async () => {
  await cleanup();
  await pool.end();
});

test('record + history : messages transmis seulement, vus par chacun des deux joueurs', async () => {
  await chat.record({ sessionId: SESSION, senderId: alice.id, recipientId: bob.id, body: 'Bonne partie' }, query);
  await chat.record({ sessionId: SESSION, senderId: alice.id, recipientId: bob.id, body: 'connard', refused: 'insult' }, query);
  await chat.record({ sessionId: SESSION, senderId: bob.id, recipientId: alice.id, body: 'Merci' }, query);

  const forBob = await chat.history(SESSION, bob.id, query);
  assert.deepEqual(forBob.map(m => [m.text, m.mine]), [['Bonne partie', false], ['Merci', true]]);
  assert.deepEqual(await chat.history(SESSION, carl.id, query), [], 'un tiers ne voit rien');

  const { rows } = await pool.query(`SELECT refused FROM chat_messages WHERE session_id = $1 AND refused IS NOT NULL`, [SESSION]);
  assert.deepEqual(rows, [{ refused: 'insult' }], 'la tentative refusée est gardée');
});

test('purge : messages de plus de 30 jours effacés', async () => {
  const { rows } = await pool.query(`
    INSERT INTO chat_messages (session_id, sender_id, recipient_id, body, created_at)
    VALUES ($1, $2, $3, 'ancien', NOW() - INTERVAL '31 days') RETURNING id`, [SESSION, alice.id, bob.id]);
  await chat.purgeOldMessages(query);
  const left = await pool.query(`SELECT body FROM chat_messages WHERE session_id = $1 ORDER BY id`, [SESSION]);
  assert.ok(!left.rows.some(r => r.body === 'ancien'), `message ${rows[0].id} effacé`);
  assert.ok(left.rows.some(r => r.body === 'Bonne partie'), 'les récents restent');
});

test('préférence chatEnabled : activée par défaut, désactivable dans le profil', async () => {
  const token = signToken({ id: carl.id, username: carl.username });
  const me = await request.get('/api/users/me').set('Authorization', `Bearer ${token}`);
  assert.equal(me.body.chatEnabled, true);

  const put = await request.put('/api/users/me/preferences').set('Authorization', `Bearer ${token}`).send({ chatEnabled: false });
  assert.equal(put.status, 200);
  assert.equal(put.body.chatEnabled, false);

  assert.deepEqual(await chat.prefs(carl.id, alice.id, query),
    { senderEnabled: false, recipientEnabled: true, muted: false, mutedUntil: null });
});
