'use strict';

// Chat en partie en ligne (#360) : persistance des messages et préférences.
// Le serveur temps réel (wsServer) reçoit ces fonctions par injection : ses
// tests n'ouvrent pas de connexion à la base.

const { query: defaultQuery } = require('../db');
const { activeSanctions } = require('./moderation');

const CHAT_RETENTION_DAYS = 30;
const HISTORY_LIMIT = 50;

/**
 * Ce qui décide de l'envoi : chat activé chez l'expéditeur et chez le
 * destinataire, chat de l'expéditeur coupé par l'administrateur.
 */
async function prefs(senderId, recipientId, query = defaultQuery) {
  const { rows } = await query(
    `SELECT id, chat_enabled FROM users WHERE id = ANY($1::uuid[])`, [[senderId, recipientId]]);
  const enabled = (id) => rows.find(r => r.id === id)?.chat_enabled === true;
  const { muted, mutedUntil } = await activeSanctions(senderId, query);
  return { senderEnabled: enabled(senderId), recipientEnabled: enabled(recipientId), muted, mutedUntil };
}

/** Enregistre un message (transmis ou refusé). */
async function record({ sessionId, senderId, recipientId, body, refused = null }, query = defaultQuery) {
  const { rows } = await query(`
    INSERT INTO chat_messages (session_id, sender_id, recipient_id, body, refused)
    VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at`,
  [sessionId, senderId, recipientId, body.slice(0, 200), refused]);
  return { id: String(rows[0].id), at: rows[0].created_at.getTime() };
}

/** Messages transmis d'une session, du plus ancien au plus récent, vus par `userId`. */
async function history(sessionId, userId, query = defaultQuery) {
  const { rows } = await query(`
    SELECT id, sender_id, body, created_at FROM (
      SELECT id, sender_id, body, created_at FROM chat_messages
      WHERE session_id = $1 AND refused IS NULL AND (sender_id = $2 OR recipient_id = $2)
      ORDER BY created_at DESC, id DESC LIMIT ${HISTORY_LIMIT}
    ) m ORDER BY created_at, id`, [sessionId, userId]);
  return rows.map(r => ({ id: String(r.id), mine: r.sender_id === userId, text: r.body, at: r.created_at.getTime() }));
}

/**
 * Efface les messages plus anciens que la durée de conservation, sauf ceux d'une
 * partie dont un signalement est encore ouvert : gardés jusqu'à la décision.
 */
async function purgeOldMessages(query = defaultQuery) {
  const { rowCount } = await query(`
    DELETE FROM chat_messages m
    WHERE m.created_at < NOW() - make_interval(days => $1)
      AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.session_id = m.session_id AND r.status = 'open')`,
  [CHAT_RETENTION_DAYS]);
  return rowCount;
}

module.exports = { prefs, record, history, purgeOldMessages, CHAT_RETENTION_DAYS };
