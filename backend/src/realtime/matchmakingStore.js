'use strict';

// ─── File de matchmaking dans Redis (#31) ─────────────────────────────────────
// Remplace les Maps en mémoire du Matchmaker par un stockage Redis partagé entre
// instances. Par variante : un sorted set `mm:z:{variant}` (score = Elo) pour
// l'ordre, et un hash `mm:t:{userId}` portant le ticket complet. La logique
// d'appariement (fenêtre d'Elo, plus proche voisin) reste la fonction pure
// `pairTickets` de matchmaking.js — une seule source de vérité avec la file en
// mémoire d'origine.
//
// La boucle d'appariement (wsServer) est protégée par un verrou Redis pour qu'une
// seule instance apparie à un instant donné (sinon doublons de parties).

//
// Tournois (#345) : une file par tournoi, `mm:z:t:{tournamentId}`, listée dans
// le set `mm:tq`. Le ticket porte alors `tournamentId` et `lastOpponent` (pas
// de revanche immédiate, cf. avoidRematch).

const { randomUUID } = require('crypto');
const { getClient } = require('../redis/client');
const { pairTickets, avoidRematch } = require('./matchmaking');

const VARIANTS = ['classic', 'mondoubleau'];
const Z = (variant) => `mm:z:${variant}`;     // sorted set userId -> rating
const T = (userId) => `mm:t:${userId}`;       // hash ticket
const TZ = (tournamentId) => `mm:z:t:${tournamentId}`; // file d'un tournoi
const TQ = 'mm:tq';                           // tournois ayant une file
const LAST = (tournamentId, userId) => `mm:last:${tournamentId}:${userId}`; // dernier adversaire
const LAST_TTL_MS = 24 * 60 * 60 * 1000;

// Propositions d'appariement (#367) : une paire dont un joueur est « occupé »
// (il joue contre l'ordinateur en attendant) n'est pas lancée d'office. Elle
// attend la confirmation de chacun jusqu'à l'échéance.
const P = (id) => `mm:p:${id}`;               // hash : a, b (tickets JSON), ua, ub, deadline, acc:{userId}
const PU = (userId) => `mm:pu:${userId}`;     // proposition en cours d'un joueur
const PZ = 'mm:pz';                           // propositions par échéance (sweep)

const ZREM_IF_NO_TICKET = `
if redis.call('EXISTS', KEYS[2]) == 0 then return redis.call('ZREM', KEYS[1], ARGV[1]) end
return 0`;

// Confirme pour un joueur de la proposition, seulement si elle existe encore :
// un HSET sur une proposition déjà résolue la recréerait à moitié.
const ACCEPT_IF_MEMBER = `
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
local ua = redis.call('HGET', KEYS[1], 'ua')
local ub = redis.call('HGET', KEYS[1], 'ub')
if ARGV[1] ~= ua and ARGV[1] ~= ub then return 0 end
redis.call('HSET', KEYS[1], 'acc:' .. ARGV[1], '1')
return 1`;

const DEL_IF_EQUAL = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`;

const DEFAULT_PARAMS = { initialWindow: 50, growthPerStep: 25, stepMs: 3000, fallbackMs: 30000, rematchAfterMs: 20000 };

/**
 * Inscrit (ou réinscrit) un joueur ; un seul ticket par joueur, toutes files
 * confondues. Avec `tournamentId`, dans la file de ce tournoi (#345).
 */
async function join({ userId, name, rating, variant, tournamentId = null, away = false }, now = Date.now()) {
  await leave(userId);
  const r = getClient();
  // Entrée de file et ticket écrits ensemble (#234) : jamais l'un sans l'autre.
  if (tournamentId) {
    const lastOpponent = (await r.get(LAST(tournamentId, userId))) || '';
    await r.multi()
      .zadd(TZ(tournamentId), rating, userId)
      .sadd(TQ, tournamentId)
      .hset(T(userId), { userId, name, rating, variant, joinedAt: now, tournamentId, lastOpponent })
      .exec();
    return;
  }
  await r.multi()
    .zadd(Z(variant), rating, userId)
    .hset(T(userId), { userId, name, rating, variant, joinedAt: now, ...(away ? { away: '1' } : {}) })
    .exec();
}

/**
 * Marque le joueur « occupé » : il joue contre l'ordinateur en attendant
 * (#367). Seulement dans la file ordinaire ; sans ticket, rien n'est écrit.
 */
async function setAway(userId, away) {
  const r = getClient();
  const [variant, tournamentId] = await r.hmget(T(userId), 'variant', 'tournamentId');
  if (!variant || tournamentId) return false;
  if (away) await r.hset(T(userId), 'away', '1');
  else await r.hdel(T(userId), 'away');
  return true;
}

/** Retient le dernier adversaire de chacun dans un tournoi (#345). */
async function rememberOpponents(tournamentId, a, b) {
  await getClient().multi()
    .set(LAST(tournamentId, a), b, 'PX', LAST_TTL_MS)
    .set(LAST(tournamentId, b), a, 'PX', LAST_TTL_MS)
    .exec();
}

/**
 * Retire un joueur de sa file. Renvoie true s'il avait un ticket. Sans ticket,
 * le joueur est quand même retiré de toutes les files (#234) : une entrée
 * orpheline serait sinon comptée « en file » pour toujours.
 */
async function leave(userId) {
  const r = getClient();
  const [variant, tournamentId] = await r.hmget(T(userId), 'variant', 'tournamentId');
  const pipe = r.multi();
  for (const v of VARIANTS) pipe.zrem(Z(v), userId);
  if (tournamentId) pipe.zrem(TZ(tournamentId), userId);
  pipe.del(T(userId));
  await pipe.exec();
  return !!variant;
}

/** Tournois ayant une file ouverte. */
async function tournamentQueues() {
  return getClient().smembers(TQ);
}

/** Taille de la file d'un tournoi. */
async function tournamentSize(tournamentId) {
  return getClient().zcard(TZ(tournamentId));
}

/**
 * Ferme la file d'un tournoi terminé (#345) : retire ses tickets et renvoie les
 * joueurs qui attendaient, pour les prévenir.
 */
async function closeTournament(tournamentId) {
  const r = getClient();
  const ids = await r.zrange(TZ(tournamentId), 0, -1);
  const waiting = [];
  for (const id of ids) {
    if ((await r.hget(T(id), 'tournamentId')) === tournamentId) {
      await r.del(T(id));
      waiting.push(id);
    }
  }
  await r.multi().del(TZ(tournamentId)).srem(TQ, tournamentId).exec();
  return waiting;
}

async function has(userId) {
  return (await getClient().exists(T(userId))) === 1;
}

async function size(variant) {
  return getClient().zcard(Z(variant));
}

/** Joueurs en attente, toutes files confondues (tournois compris). */
async function totalSize() {
  const r = getClient();
  const keys = [...VARIANTS.map(Z), ...(await tournamentQueues()).map(TZ)];
  const counts = await Promise.all(keys.map(k => r.zcard(k)));
  return counts.reduce((a, b) => a + b, 0);
}

/**
 * Tickets d'une file, désérialisés (rating/joinedAt en nombres). `variant`
 * désigne une file de variante ; `{ tournamentId }` celle d'un tournoi.
 */
async function listTickets(queue) {
  const r = getClient();
  const key = typeof queue === 'object' && queue ? TZ(queue.tournamentId) : Z(queue);
  const ids = await r.zrange(key, 0, -1);
  const tickets = await Promise.all(ids.map(id => r.hgetall(T(id))));
  // Entrées sans ticket (#234) : retirées au passage. Le script revérifie
  // l'absence du ticket au moment du retrait, pour ne pas sortir de la file un
  // joueur qui vient de s'y réinscrire.
  for (const [i, id] of ids.entries()) {
    if (!(tickets[i] && tickets[i].userId)) await r.eval(ZREM_IF_NO_TICKET, 2, key, T(id), id);
  }
  return tickets
    .filter(t => t && t.userId)
    .map(t => ({
      userId: t.userId, name: t.name, rating: Number(t.rating), variant: t.variant, joinedAt: Number(t.joinedAt),
      ...(t.away === '1' ? { away: true } : {}),
      ...(t.tournamentId ? { tournamentId: t.tournamentId, lastOpponent: t.lastOpponent || null } : {}),
    }));
}

/**
 * Apparie sur toutes les variantes et retire les appariés de Redis.
 * @returns {Promise<Array<[ticket, ticket]>>}
 */
async function findMatches(params = DEFAULT_PARAMS, now = Date.now()) {
  const pairs = [];
  const take = async (found) => {
    for (const [a, b] of found) {
      await leave(a.userId);
      await leave(b.userId);
      pairs.push([a, b]);
    }
  };
  for (const variant of VARIANTS) {
    const tickets = await listTickets(variant);
    if (tickets.length >= 2) await take(pairTickets(tickets, params, now));
  }
  // Tournois (#345) : mêmes règles, sans revanche immédiate.
  const canPair = avoidRematch(params.rematchAfterMs ?? DEFAULT_PARAMS.rematchAfterMs);
  for (const tournamentId of await tournamentQueues()) {
    const tickets = await listTickets({ tournamentId });
    if (tickets.length >= 2) await take(pairTickets(tickets, params, now, canPair));
  }
  return pairs;
}

// ── Propositions d'appariement (#367) ──

/**
 * Enregistre la proposition d'une paire. Le joueur disponible (non occupé) est
 * confirmé d'office. Renvoie l'id.
 */
async function createProposal(a, b, deadline) {
  const id = randomUUID();
  const fields = { a: JSON.stringify(a), b: JSON.stringify(b), ua: a.userId, ub: b.userId, deadline };
  for (const t of [a, b]) if (!t.away) fields[`acc:${t.userId}`] = '1';
  await getClient().multi()
    .hset(P(id), fields)
    .set(PU(a.userId), id)
    .set(PU(b.userId), id)
    .zadd(PZ, deadline, id)
    .exec();
  return id;
}

function parseProposal(id, h) {
  if (!h || !h.ua) return null;
  const accepted = new Set(Object.keys(h).filter(k => k.startsWith('acc:')).map(k => k.slice(4)));
  return { id, a: JSON.parse(h.a), b: JSON.parse(h.b), deadline: Number(h.deadline), accepted };
}

/** Proposition en cours d'un joueur, ou null. */
async function proposalOf(userId) {
  return getClient().get(PU(userId));
}

/**
 * Confirmation d'un joueur. Renvoie la proposition à jour, ou null si elle
 * n'existe plus ou ne le concerne pas.
 */
async function acceptProposal(id, userId) {
  const r = getClient();
  if (!(await r.eval(ACCEPT_IF_MEMBER, 1, P(id), userId))) return null;
  return parseProposal(id, await r.hgetall(P(id)));
}

/**
 * Réclame la proposition pour la résoudre (lancer la partie, ou l'annuler) :
 * seul l'appelant dont la suppression aboutit la reçoit, les autres ont null.
 * Une seule résolution, même entre instances.
 */
async function claimProposal(id) {
  const r = getClient();
  const p = parseProposal(id, await r.hgetall(P(id)));
  if (!p || (await r.del(P(id))) !== 1) return null;
  await r.zrem(PZ, id);
  // Ne retire que le pointeur vers CETTE proposition.
  for (const uid of [p.a.userId, p.b.userId]) await r.eval(DEL_IF_EQUAL, 1, PU(uid), id);
  return p;
}

/** Propositions dont l'échéance est passée. */
async function expiredProposals(now = Date.now()) {
  return getClient().zrangebyscore(PZ, '-inf', now);
}

/** Vide la file (utilitaire de test). */
async function reset() {
  const r = getClient();
  for (const v of VARIANTS) {
    const ids = await r.zrange(Z(v), 0, -1);
    if (ids.length) await r.del(...ids.map(T));
    await r.del(Z(v));
  }
  for (const tournamentId of await tournamentQueues()) await closeTournament(tournamentId);
}

module.exports = {
  join, leave, has, size, totalSize, listTickets, findMatches, reset, DEFAULT_PARAMS,
  rememberOpponents, tournamentQueues, tournamentSize, closeTournament,
  setAway, createProposal, proposalOf, acceptProposal, claimProposal, expiredProposals,
};
