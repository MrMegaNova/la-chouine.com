'use strict';

// Env requis par config.js, posé avant tout require (aucune DB n'est touchée :
// getRating et onMatchComplete sont injectés).
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_secret';
process.env.SMTP_HOST = process.env.SMTP_HOST || 'localhost';
process.env.PGUSER = process.env.PGUSER || 'x';
process.env.PGPASSWORD = process.env.PGPASSWORD || 'x';
process.env.PGDATABASE = process.env.PGDATABASE || 'x';
process.env.PGHOST = process.env.PGHOST || 'localhost';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://mock';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { WebSocket } = require('ws');

const { useMockRedis, flush, closeRedis } = require('./helpers/redis');
const bus = require('../src/realtime/bus');
const { attachWebSocketServer } = require('../src/realtime/wsServer');
const { signToken } = require('../src/middleware/auth');

const delay = (ms) => new Promise(r => setTimeout(r, ms));
const once = (em, ev) => new Promise(res => em.once(ev, res));

test('matchmaking WS : deux joueurs en file sont appariés et reçoivent leur partie', async (t) => {
  const redis = useMockRedis(6); await flush(redis); await bus.stop();
  const server = http.createServer();
  const ratings = { u1: 1500, u2: 1510 };
  const handle = await attachWebSocketServer(server, {
    tickMs: 15,
    getRating: (userId) => Promise.resolve(ratings[userId] ?? 1500),
    onMatchComplete: () => {}, // pas de DB
  });
  await new Promise(r => server.listen(0, r));
  const port = server.address().port;
  t.after(async () => { handle.stop(); server.close(); await closeRedis(); });

  const t1 = signToken({ id: 'u1', username: 'Alice' });
  const t2 = signToken({ id: 'u2', username: 'Bob' });
  const ws1 = new WebSocket(`ws://localhost:${port}/ws?token=${t1}`);
  const ws2 = new WebSocket(`ws://localhost:${port}/ws?token=${t2}`);
  const msgs1 = [], msgs2 = [];
  ws1.on('message', d => msgs1.push(JSON.parse(d.toString())));
  ws2.on('message', d => msgs2.push(JSON.parse(d.toString())));
  t.after(() => { ws1.close(); ws2.close(); });

  await Promise.all([once(ws1, 'open'), once(ws2, 'open')]);

  // Les deux rejoignent la file « classique ».
  ws1.send(JSON.stringify({ t: 'queue', action: 'join', variant: 'classic' }));
  ws2.send(JSON.stringify({ t: 'queue', action: 'join', variant: 'classic' }));

  // Laisse la boucle d'appariement tourner.
  await delay(120);

  // (1) Chacun reçoit l'accusé de mise en file.
  assert.ok(msgs1.some(m => m.t === 'queue' && m.status === 'searching'));
  assert.ok(msgs2.some(m => m.t === 'queue' && m.status === 'searching'));

  // (2) Chacun reçoit « match trouvé » avec le nom de l'adversaire.
  const mf1 = msgs1.find(m => m.t === 'matchFound');
  const mf2 = msgs2.find(m => m.t === 'matchFound');
  assert.ok(mf1 && mf2, 'les deux joueurs reçoivent matchFound');
  assert.equal(mf1.opponent, 'Bob');
  assert.equal(mf2.opponent, 'Alice');
  assert.equal(mf1.sessionId, mf2.sessionId);

  // (3) Chacun reçoit l'état initial de SA partie (siège cohérent, main visible).
  const st1 = msgs1.filter(m => m.t === 'state').pop();
  const st2 = msgs2.filter(m => m.t === 'state').pop();
  assert.ok(st1 && st2);
  assert.ok([0, 1].includes(st1.state.you));
  assert.ok(st1.state.players[st1.state.you].hand, 'sa propre main est visible');
  assert.equal(st1.state.players[1 - st1.state.you].hand, undefined, 'la main adverse est masquée');
});

test('tournoi WS : file du tournoi, partie classée liée au tournoi, fermeture de la file (#345)', async (t) => {
  const redis = useMockRedis(6); await flush(redis); await bus.stop();
  const server = http.createServer();
  const open = new Set(['T-ok']);
  const recorded = [];
  let close = [];
  const handle = await attachWebSocketServer(server, {
    tickMs: 15,
    sweepMs: 15,
    tournamentTickMs: 15,
    getRating: () => Promise.resolve(1500),
    onMatchComplete: (o) => { recorded.push(o); },
    tournamentJoin: async (id) => (open.has(id)
      ? { tournament: { id, variant: 'mondoubleau' } }
      : { error: 'Le tournoi est terminé.' }),
    tournamentTick: async ({ queuedTournamentIds }) => { const c = close.filter(id => queuedTournamentIds.includes(id)); close = []; return c; },
  });
  await new Promise(r => server.listen(0, r));
  const port = server.address().port;
  t.after(async () => { handle.stop(); server.close(); await closeRedis(); });

  const connect = (id, name) => {
    const ws = new WebSocket(`ws://localhost:${port}/ws?token=${signToken({ id, username: name })}`);
    const msgs = [];
    ws.on('message', d => msgs.push(JSON.parse(d.toString())));
    t.after(() => ws.close());
    return { ws, msgs };
  };
  const p1 = connect('t1', 'Alice'), p2 = connect('t2', 'Bob'), p3 = connect('t3', 'Chloé');
  await Promise.all([p1, p2, p3].map(p => once(p.ws, 'open')));

  // Tournoi fermé : refus explicite, pas de mise en file.
  p3.ws.send(JSON.stringify({ t: 'queue', action: 'join', tournamentId: 'T-fini' }));
  await delay(60);
  const refused = p3.msgs.find(m => m.t === 'queue' && m.status === 'closed');
  assert.equal(refused?.error, 'Le tournoi est terminé.');

  // Deux joueurs du tournoi, variante imposée par le tournoi.
  p1.ws.send(JSON.stringify({ t: 'queue', action: 'join', tournamentId: 'T-ok', variant: 'classic' }));
  p2.ws.send(JSON.stringify({ t: 'queue', action: 'join', tournamentId: 'T-ok' }));
  await delay(150);
  const searching = p1.msgs.find(m => m.t === 'queue' && m.status === 'searching');
  assert.deepEqual([searching.variant, searching.tournamentId], ['mondoubleau', 'T-ok']);
  const found = p1.msgs.find(m => m.t === 'matchFound');
  assert.equal(found?.tournamentId, 'T-ok');
  assert.equal(found.rated, true, 'partie de tournoi classée');
  const state = p1.msgs.filter(m => m.t === 'state').pop().state;
  assert.equal(state.tournamentId, 'T-ok');
  assert.equal(state.variant, 'mondoubleau');

  // Abandon : le résultat transmis à l'enregistrement porte le tournoi.
  p1.ws.send(JSON.stringify({ t: 'action', action: { type: 'forfeit' } }));
  await delay(80);
  assert.equal(recorded[0]?.tournamentId, 'T-ok');
  assert.equal(recorded[0].endReason, 'abandon');

  // Le tournoi se termine pendant que Chloé attend : elle est prévenue.
  p3.ws.send(JSON.stringify({ t: 'queue', action: 'join', tournamentId: 'T-ok' }));
  await delay(60);
  close = ['T-ok'];
  await delay(120);
  const closed = p3.msgs.filter(m => m.t === 'queue' && m.status === 'closed').pop();
  assert.deepEqual([closed?.reason, closed?.tournamentId], ['tournament-over', 'T-ok']);
});

// ─── Chat en partie (#360) ────────────────────────────────────────────────────
// Ici plutôt que dans un fichier à part : les 15 index Redis de test sont pris.

/** Persistance du chat en mémoire, à la place de la base. */
function memoryChat({ disabled = [], muted = {} } = {}) {
  const rows = [];
  return {
    rows,
    prefs: async (s, r) => ({
      senderEnabled: !disabled.includes(s), recipientEnabled: !disabled.includes(r),
      muted: Object.hasOwn(muted, s), mutedUntil: muted[s] ?? null,
    }),
    record: async (m) => { rows.push(m); return { id: String(rows.length), at: Date.now() }; },
    history: async (sessionId, userId) => rows
      .filter(m => m.sessionId === sessionId && !m.refused)
      .map((m, i) => ({ id: String(i + 1), mine: m.senderId === userId, text: m.body, at: 0 })),
  };
}

async function chatPair(t, chat, ids = ['c1', 'c2', 'c3'], suspensionOf = async () => null) {
  const redis = useMockRedis(6); await flush(redis); await bus.stop();
  const server = http.createServer();
  const handle = await attachWebSocketServer(server, {
    tickMs: 15, getRating: () => Promise.resolve(1500), onMatchComplete: () => {}, chat, suspensionOf,
  });
  await new Promise(r => server.listen(0, r));
  const port = server.address().port;
  t.after(async () => { handle.stop(); server.close(); await closeRedis(); });
  const open = (id, name) => {
    const ws = new WebSocket(`ws://localhost:${port}/ws?token=${signToken({ id, username: name })}`);
    const msgs = [];
    ws.on('message', d => msgs.push(JSON.parse(d.toString())));
    t.after(() => ws.close());
    return { ws, msgs, say: (text) => ws.send(JSON.stringify({ t: 'chat', text })) };
  };
  const a = open(ids[0], 'Alice'), b = open(ids[1], 'Bob'), c = open(ids[2], 'Carl');
  await Promise.all([once(a.ws, 'open'), once(b.ws, 'open'), once(c.ws, 'open')]);
  a.ws.send(JSON.stringify({ t: 'queue', action: 'join', variant: 'classic' }));
  b.ws.send(JSON.stringify({ t: 'queue', action: 'join', variant: 'classic' }));
  await delay(120);
  assert.ok(a.msgs.some(m => m.t === 'matchFound'));
  return { a, b, c, port, open };
}

test('chat WS : les deux joueurs échangent, un tiers ne reçoit rien (#360)', async (t) => {
  const chat = memoryChat();
  const { a, b, c } = await chatPair(t, chat);

  a.say('  Bonne   partie !  ');
  await delay(60);
  const got = b.msgs.find(m => m.t === 'chat');
  assert.deepEqual({ text: got.text, mine: got.mine }, { text: 'Bonne partie !', mine: false });
  assert.ok(a.msgs.some(m => m.t === 'chat' && m.mine === true), 'écho à l’expéditeur');
  assert.ok(!c.msgs.some(m => m.t === 'chat'), 'un joueur hors de la partie ne reçoit rien');
  c.say('coucou');
  await delay(40);
  assert.equal(c.msgs.find(m => m.t === 'chatRefused').reason, 'nogame');
  assert.equal(chat.rows.length, 1);
});

test('chat WS : insulte refusée et gardée, anti-flood, répétition (#360)', async (t) => {
  const chat = memoryChat();
  const { a, b } = await chatPair(t, chat);

  a.say('t es un c 0 n n a r d');
  await delay(40);
  assert.equal(a.msgs.find(m => m.t === 'chatRefused').reason, 'insult');
  assert.ok(!b.msgs.some(m => m.t === 'chat'), 'jamais transmis');
  assert.equal(chat.rows[0].refused, 'insult', 'gardé pour l’administrateur');

  await delay(1050);
  a.say('Bien joué');
  a.say('Merci');
  await delay(40);
  assert.equal(b.msgs.filter(m => m.t === 'chat').length, 1);
  assert.ok(a.msgs.some(m => m.t === 'chatRefused' && m.reason === 'flood'));

  await delay(1050);
  a.say('Bien joué');
  await delay(40);
  assert.ok(a.msgs.some(m => m.t === 'chatRefused' && m.reason === 'repeat'));
});

test('chat WS : chat désactivé chez l’un ou l’autre, chat suspendu (#360)', async (t) => {
  const chat = memoryChat({ disabled: ['c2'], muted: { c1: Date.now() + 60_000 } });
  const { a, b } = await chatPair(t, chat);
  a.say('Bonjour');
  b.say('Salut');
  await delay(40);
  assert.equal(a.msgs.find(m => m.t === 'chatRefused').reason, 'muted');
  assert.equal(b.msgs.find(m => m.t === 'chatRefused').reason, 'disabled');
  assert.equal(chat.rows.length, 0);
});

test('chat WS : historique renvoyé à la reconnexion (#360)', async (t) => {
  const chat = memoryChat();
  const { a, b, open } = await chatPair(t, chat);
  a.say('Bonne partie');
  await delay(40);
  b.ws.close();
  await delay(40);
  const again = open('c2', 'Bob');
  await once(again.ws, 'open');
  await delay(80);
  const hist = again.msgs.find(m => m.t === 'chatHistory');
  assert.deepEqual(hist.messages.map(m => [m.text, m.mine]), [['Bonne partie', false]]);
});

test('suspension WS : ni file, ni défi pour un compte suspendu (#360)', async (t) => {
  const redis = useMockRedis(6); await flush(redis); await bus.stop();
  const server = http.createServer();
  const handle = await attachWebSocketServer(server, {
    tickMs: 15, getRating: () => Promise.resolve(1500), onMatchComplete: () => {},
    areFriends: async () => true,
    suspensionOf: async (id) => (id === 's1' ? 'Votre compte est suspendu.' : null),
  });
  await new Promise(r => server.listen(0, r));
  const port = server.address().port;
  t.after(async () => { handle.stop(); server.close(); await closeRedis(); });
  const ws = new WebSocket(`ws://localhost:${port}/ws?token=${signToken({ id: 's1', username: 'Sus' })}`);
  const msgs = [];
  ws.on('message', d => msgs.push(JSON.parse(d.toString())));
  t.after(() => ws.close());
  await once(ws, 'open');
  ws.send(JSON.stringify({ t: 'queue', action: 'join', variant: 'classic' }));
  ws.send(JSON.stringify({ t: 'challenge', action: 'invite', to: 's2', variant: 'classic' }));
  await delay(80);
  const errors = msgs.filter(m => m.t === 'error' && m.code === 'SUSPENDED');
  assert.equal(errors.length, 2);
  assert.ok(!msgs.some(m => m.t === 'queue' && m.status === 'searching'));
});

// ── Jouer contre l'ordinateur en attendant (#367) ──
async function awaySetup(t, opts = {}) {
  const redis = useMockRedis(6); await flush(redis); await bus.stop();
  const server = http.createServer();
  const handle = await attachWebSocketServer(server, {
    tickMs: 15, getRating: () => Promise.resolve(1500), onMatchComplete: () => {}, ...opts,
  });
  await new Promise(r => server.listen(0, r));
  const port = server.address().port;
  t.after(async () => { handle.stop(); server.close(); await closeRedis(); });
  const open = async (id, name) => {
    const ws = new WebSocket(`ws://localhost:${port}/ws?token=${signToken({ id, username: name })}`);
    const msgs = [];
    ws.on('message', d => msgs.push(JSON.parse(d.toString())));
    t.after(() => ws.close());
    await once(ws, 'open');
    const say = (obj) => ws.send(JSON.stringify(obj));
    return { ws, msgs, say, last: (pred) => msgs.filter(pred).pop() };
  };
  // Alice joue contre l'ordinateur en attendant, puis Bob arrive.
  const alice = await open('a1', 'Alice');
  alice.say({ t: 'queue', action: 'join', variant: 'classic' });
  await delay(30); // les messages d'un socket sont traités en parallèle
  alice.say({ t: 'queue', action: 'away', away: true });
  await delay(40);
  const bob = await open('b1', 'Bob');
  bob.say({ t: 'queue', action: 'join', variant: 'classic' });
  await delay(80);
  return { redis, alice, bob, open };
}

test('#367 : un joueur occupé reçoit une proposition ; sa confirmation lance la partie', async (t) => {
  const { alice, bob } = await awaySetup(t);
  const pa = alice.last(m => m.t === 'matchProposal');
  const pb = bob.last(m => m.t === 'matchProposal');
  assert.ok(pa && pb, 'proposition envoyée aux deux');
  assert.equal(pa.confirm, true);
  assert.equal(pb.confirm, false);
  assert.equal(pa.opponent, 'Bob');
  assert.equal(pa.proposalId, pb.proposalId);
  assert.ok(!alice.msgs.some(m => m.t === 'matchFound'), 'pas de partie lancée d’office');

  alice.say({ t: 'queue', action: 'accept', proposalId: pa.proposalId });
  await delay(60);
  assert.ok(alice.msgs.some(m => m.t === 'matchFound' && m.opponent === 'Bob' && m.rated === true));
  assert.ok(bob.msgs.some(m => m.t === 'matchFound' && m.opponent === 'Alice'));
});

test('#367 : refus → le joueur occupé quitte la file, l’autre y retourne avec son ancienneté', async (t) => {
  const { redis, alice, bob } = await awaySetup(t);
  // Pendant la proposition, aucun des deux n'est en file.
  assert.equal(await redis.exists('mm:t:b1'), 0);
  alice.say({ t: 'queue', action: 'decline' });
  await delay(60);
  assert.ok(alice.last(m => m.t === 'queue' && m.status === 'left' && m.reason === 'declined'));
  assert.ok(bob.last(m => m.t === 'queue' && m.status === 'searching' && m.requeued === true));
  assert.equal(await redis.exists('mm:t:a1'), 0);
  assert.equal(await redis.exists('mm:t:b1'), 1);
  const since = Number(await redis.hget('mm:t:b1', 'joinedAt'));
  assert.ok(Date.now() - since >= 100, 'ancienneté conservée');
  assert.ok(!bob.msgs.some(m => m.t === 'matchFound'));
});

test('#367 : sans réponse avant l’échéance, la proposition échoue', async (t) => {
  const { redis, alice, bob } = await awaySetup(t, { proposalMs: 60 });
  await delay(120);
  assert.ok(alice.last(m => m.t === 'queue' && m.status === 'left' && m.reason === 'expired'));
  assert.ok(bob.last(m => m.t === 'queue' && m.status === 'searching' && m.requeued === true));
  assert.equal(await redis.exists('mm:t:a1'), 0);
  // Confirmer trop tard ne lance rien.
  alice.say({ t: 'queue', action: 'accept', proposalId: alice.last(m => m.t === 'matchProposal').proposalId });
  await delay(60);
  assert.ok(!alice.msgs.some(m => m.t === 'matchFound'));
});

test('#367 : déconnexion du joueur occupé = refus ; deux joueurs disponibles jouent tout de suite', async (t) => {
  const { alice, bob, open } = await awaySetup(t);
  alice.ws.close();
  await delay(60);
  assert.ok(bob.last(m => m.t === 'queue' && m.status === 'searching' && m.requeued === true));
  // Un nouveau joueur disponible : partie immédiate, sans proposition.
  const carl = await open('c1', 'Carl');
  carl.say({ t: 'queue', action: 'join', variant: 'classic' });
  await delay(80);
  assert.ok(carl.msgs.some(m => m.t === 'matchFound' && m.opponent === 'Bob'));
  assert.ok(!carl.msgs.some(m => m.t === 'matchProposal'));
});
