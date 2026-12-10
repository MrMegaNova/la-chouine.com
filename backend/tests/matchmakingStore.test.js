'use strict';

// File de matchmaking Redis (#31) : mêmes garanties que la file en mémoire
// (Matchmaker), mais sur un stockage partageable entre instances. La logique
// d'appariement étant la fonction pure `pairTickets`, on vérifie surtout le
// stockage (join/leave/unicité, désérialisation des nombres) et que la fenêtre
// d'Elo élargie par l'attente s'applique bien via le store.

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_secret';
process.env.SMTP_HOST = process.env.SMTP_HOST || 'localhost';
process.env.PGUSER = process.env.PGUSER || 'x';
process.env.PGPASSWORD = process.env.PGPASSWORD || 'x';
process.env.PGDATABASE = process.env.PGDATABASE || 'x';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://mock';

const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { useMockRedis, flush, closeRedis } = require('./helpers/redis');
const store = require('../src/realtime/matchmakingStore');

let redis;
beforeEach(async () => { redis = useMockRedis(2); await flush(redis); }); // db 2 : isolation fichier
after(closeRedis); // ferme les connexions (vrai Redis : sinon node --test ne sort pas)

test('join/leave : un seul ticket par joueur, compté par variante', async () => {
  await store.join({ userId: 'u1', name: 'A', rating: 1500, variant: 'classic' });
  await store.join({ userId: 'u2', name: 'B', rating: 1520, variant: 'classic' });
  await store.join({ userId: 'u3', name: 'C', rating: 1500, variant: 'mondoubleau' });

  assert.equal(await store.size('classic'), 2);
  assert.equal(await store.size('mondoubleau'), 1);
  assert.equal(await store.totalSize(), 3);
  assert.equal(await store.has('u1'), true);

  // Re-join dans une autre variante : déplace, ne duplique pas.
  await store.join({ userId: 'u1', name: 'A', rating: 1500, variant: 'mondoubleau' });
  assert.equal(await store.size('classic'), 1);
  assert.equal(await store.size('mondoubleau'), 2);
  assert.equal(await store.totalSize(), 3);

  assert.equal(await store.leave('u1'), true);
  assert.equal(await store.has('u1'), false);
  assert.equal(await store.leave('u1'), false); // déjà parti
});

test('listTickets : nombres désérialisés', async () => {
  await store.join({ userId: 'u1', name: 'A', rating: 1500, variant: 'classic' }, 1000);
  const [t] = await store.listTickets('classic');
  assert.equal(t.rating, 1500);
  assert.equal(typeof t.rating, 'number');
  assert.equal(t.joinedAt, 1000);
  assert.equal(typeof t.joinedAt, 'number');
});

test('findMatches : apparie deux joueurs proches et les retire de la file', async () => {
  await store.join({ userId: 'u1', name: 'A', rating: 1500, variant: 'classic' }, 0);
  await store.join({ userId: 'u2', name: 'B', rating: 1510, variant: 'classic' }, 0);

  const pairs = await store.findMatches(store.DEFAULT_PARAMS, 0);
  assert.equal(pairs.length, 1);
  const ids = pairs[0].map(t => t.userId).sort();
  assert.deepEqual(ids, ['u1', 'u2']);
  assert.equal(await store.totalSize(), 0); // retirés
});

test('findMatches : écart trop grand non apparié, sauf après élargissement de la fenêtre', async () => {
  await store.join({ userId: 'u1', name: 'A', rating: 1000, variant: 'classic' }, 0);
  await store.join({ userId: 'u2', name: 'B', rating: 1400, variant: 'classic' }, 0);

  // À t=0, écart 400 > fenêtre initiale 50 → pas d'appariement.
  assert.equal((await store.findMatches(store.DEFAULT_PARAMS, 0)).length, 0);
  assert.equal(await store.totalSize(), 2);

  // Au-delà de fallbackMs, fenêtre infinie → appariés.
  const pairs = await store.findMatches(store.DEFAULT_PARAMS, store.DEFAULT_PARAMS.fallbackMs + 1);
  assert.equal(pairs.length, 1);
  assert.equal(await store.totalSize(), 0);
});

test('findMatches : variantes cloisonnées (jamais d’appariement inter-variante)', async () => {
  await store.join({ userId: 'u1', name: 'A', rating: 1500, variant: 'classic' }, 0);
  await store.join({ userId: 'u2', name: 'B', rating: 1500, variant: 'mondoubleau' }, 0);
  assert.equal((await store.findMatches(store.DEFAULT_PARAMS, store.DEFAULT_PARAMS.fallbackMs + 1)).length, 0);
});

test('file (#234) : une entrée sans ticket est retirée par leave()', async () => {
  await redis.zadd('mm:z:classic', 1500, 'orphelin');
  await redis.zadd('mm:z:mondoubleau', 1500, 'orphelin');
  assert.equal(await store.totalSize(), 2);
  assert.equal(await store.leave('orphelin'), false, 'pas de ticket');
  assert.equal(await store.totalSize(), 0);
});

test('file (#234) : une entrée sans ticket est purgée à l’appariement, les tickets restent', async () => {
  await store.join({ userId: 'u1', name: 'A', rating: 1500, variant: 'classic' });
  await redis.zadd('mm:z:classic', 1500, 'orphelin');
  assert.equal(await store.totalSize(), 2);

  const tickets = await store.listTickets('classic');
  assert.deepEqual(tickets.map(t => t.userId), ['u1']);
  assert.equal(await store.totalSize(), 1);
  assert.equal(await store.has('u1'), true);
});

test('file (#234) : join écrit l’entrée et le ticket ensemble', async () => {
  await store.join({ userId: 'u1', name: 'A', rating: 1500, variant: 'classic' });
  await store.join({ userId: 'u1', name: 'A', rating: 1500, variant: 'mondoubleau' });
  assert.equal(await store.size('classic'), 0);
  assert.equal(await store.size('mondoubleau'), 1);
  assert.equal(await redis.hget('mm:t:u1', 'variant'), 'mondoubleau');
});

// ─── Tournois (#345) ──────────────────────────────────────────────────────────

test('tournoi : file propre au tournoi, comptée, quittée et fermée', async () => {
  await store.join({ userId: 'u1', name: 'A', rating: 1500, variant: 'classic', tournamentId: 'T1' }, 0);
  await store.join({ userId: 'u2', name: 'B', rating: 1500, variant: 'classic' }, 0);
  assert.equal(await store.size('classic'), 1, 'la file ordinaire ne contient pas le joueur du tournoi');
  assert.equal(await store.tournamentSize('T1'), 1);
  assert.equal(await store.totalSize(), 2);
  assert.deepEqual(await store.tournamentQueues(), ['T1']);

  // Passer dans la file ordinaire le retire de celle du tournoi.
  await store.join({ userId: 'u1', name: 'A', rating: 1500, variant: 'classic' }, 0);
  assert.equal(await store.tournamentSize('T1'), 0);

  await store.join({ userId: 'u3', name: 'C', rating: 1500, variant: 'mondoubleau', tournamentId: 'T1' }, 0);
  assert.deepEqual(await store.closeTournament('T1'), ['u3']);
  assert.equal(await store.has('u3'), false);
  assert.deepEqual(await store.tournamentQueues(), []);
});

test('tournoi : appariement dans la file du tournoi seulement, sans revanche immédiate', async () => {
  const join = (userId, rating, at = 0) => store.join({ userId, name: userId, rating, variant: 'classic', tournamentId: 'T2' }, at);
  await join('a', 1500); await join('b', 1505);
  await store.join({ userId: 'x', name: 'x', rating: 1500, variant: 'classic' }, 0);
  const [pair] = await store.findMatches(store.DEFAULT_PARAMS, 0);
  assert.deepEqual(pair.map(t => t.userId).sort(), ['a', 'b']);
  assert.equal(pair[0].tournamentId, 'T2');
  assert.equal(await store.size('classic'), 1, 'le joueur hors tournoi attend toujours');

  // a et b viennent de s'affronter : pas de revanche tout de suite...
  await store.rememberOpponents('T2', 'a', 'b');
  await join('a', 1500, 1000); await join('b', 1505, 1000);
  assert.equal((await store.listTickets({ tournamentId: 'T2' })).find(t => t.userId === 'a').lastOpponent, 'b');
  assert.deepEqual(await store.findMatches(store.DEFAULT_PARAMS, 1000), []);
  // ... mais un troisième joueur, même plus éloigné, est préféré.
  await join('c', 1530, 1000);
  const [next] = await store.findMatches(store.DEFAULT_PARAMS, 1000);
  assert.ok(next.some(t => t.userId === 'c'));
  // Seuls depuis longtemps : la revanche est acceptée.
  const left = (await store.listTickets({ tournamentId: 'T2' }))[0].userId;
  await store.leave(left);
  await join('a', 1500, 1000); await join('b', 1505, 1000);
  assert.equal((await store.findMatches(store.DEFAULT_PARAMS, 1000 + store.DEFAULT_PARAMS.rematchAfterMs)).length, 1);
});

test('joueur occupé (#367) : marqué dans son ticket, jamais dans une file de tournoi', async () => {
  await store.join({ userId: 'u1', name: 'A', rating: 1500, variant: 'classic' });
  await store.join({ userId: 't1', name: 'T', rating: 1500, variant: 'classic', tournamentId: 'tour1' });
  assert.equal(await store.setAway('u1', true), true);
  assert.equal(await store.setAway('t1', true), false);
  assert.equal(await store.setAway('absent', true), false);
  assert.equal((await store.listTickets('classic')).find(t => t.userId === 'u1').away, true);
  assert.equal((await store.listTickets({ tournamentId: 'tour1' }))[0].away, undefined);
  await store.setAway('u1', false);
  assert.equal((await store.listTickets('classic'))[0].away, undefined);
  // L'appariement transmet le marqueur.
  await store.setAway('u1', true);
  await store.join({ userId: 'u2', name: 'B', rating: 1500, variant: 'classic' });
  const [[a, b]] = await store.findMatches();
  assert.deepEqual([a, b].map(t => !!t.away).sort(), [false, true]);
});

test('proposition (#367) : confirmations, une seule résolution, échéance', async () => {
  const a = { userId: 'u1', name: 'A', rating: 1500, variant: 'classic', joinedAt: 1, away: true };
  const b = { userId: 'u2', name: 'B', rating: 1510, variant: 'classic', joinedAt: 2 };
  const id = await store.createProposal(a, b, 1000);
  assert.equal(await store.proposalOf('u1'), id);
  assert.equal(await store.proposalOf('u2'), id);

  // Le joueur disponible est confirmé d'office ; un tiers ne peut pas confirmer.
  assert.equal(await store.acceptProposal(id, 'intrus'), null);
  let p = await store.acceptProposal(id, 'u2');
  assert.deepEqual([...p.accepted], ['u2']);
  p = await store.acceptProposal(id, 'u1');
  assert.deepEqual([...p.accepted].sort(), ['u1', 'u2']);
  assert.deepEqual(p.a, a);

  assert.deepEqual(await store.expiredProposals(999), []);
  assert.deepEqual(await store.expiredProposals(1000), [id]);

  // Une seule réclamation aboutit, et nettoie tout.
  const [c1, c2] = await Promise.all([store.claimProposal(id), store.claimProposal(id)]);
  assert.equal([c1, c2].filter(Boolean).length, 1);
  assert.equal(await store.proposalOf('u1'), null);
  assert.deepEqual(await store.expiredProposals(5000), []);
  // Une confirmation tardive ne recrée pas la proposition.
  assert.equal(await store.acceptProposal(id, 'u1'), null);
  assert.equal(await redis.exists(`mm:p:${id}`), 0);
});
