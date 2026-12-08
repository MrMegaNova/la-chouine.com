'use strict';

// Chat en partie (#360) : état temps réel dans Redis, partagé entre instances.
//   chat:peer:{userId}  → { sessionId, peerId } : à qui écrit ce joueur. Posé au
//                         début d'une partie, raccourci à sa fin (on peut encore
//                         se dire « bien joué » sur l'écran de fin).
//   chat:rate:{userId}  → un message par seconde au plus.
//   chat:last:{userId}  → dernier message envoyé : pas de répétition à l'identique.

const { getClient } = require('../redis/client');

const PEER_TTL_S = 4 * 60 * 60;       // une partie ne dure pas plus longtemps
const PEER_AFTER_END_S = 10 * 60;     // écran de fin, revanche
const RATE_MS = 1000;
const REPEAT_TTL_S = 60;

const K = {
  peer: (id) => `chat:peer:${id}`,
  rate: (id) => `chat:rate:${id}`,
  last: (id) => `chat:last:${id}`,
};

/** Ouvre le chat entre les deux joueurs d'une session. */
async function openSession(sessionId, a, b) {
  await getClient().multi()
    .set(K.peer(a), JSON.stringify({ sessionId, peerId: b }), 'EX', PEER_TTL_S)
    .set(K.peer(b), JSON.stringify({ sessionId, peerId: a }), 'EX', PEER_TTL_S)
    .exec();
}

/** Fin de partie : le chat reste ouvert quelques minutes pour l'écran de fin. */
async function endSession(sessionId, userIds) {
  const r = getClient();
  for (const id of userIds) {
    const peer = await peerOf(id);
    if (peer && peer.sessionId === sessionId) await r.expire(K.peer(id), PEER_AFTER_END_S);
  }
}

/** @returns {Promise<{ sessionId: string, peerId: string } | null>} */
async function peerOf(userId) {
  const raw = await getClient().get(K.peer(userId));
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/**
 * Anti-flood : un message par seconde, et pas deux fois le même de suite.
 * @returns {Promise<'ok'|'flood'|'repeat'>}
 */
async function allow(userId, text) {
  const r = getClient();
  const first = await r.set(K.rate(userId), '1', 'PX', RATE_MS, 'NX');
  if (first !== 'OK') return 'flood';
  const key = text.toLowerCase();
  if ((await r.get(K.last(userId))) === key) return 'repeat';
  await r.set(K.last(userId), key, 'EX', REPEAT_TTL_S);
  return 'ok';
}

module.exports = { openSession, endSession, peerOf, allow, K, RATE_MS };
