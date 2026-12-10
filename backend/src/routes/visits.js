'use strict';

const express = require('express');
const { query } = require('../db');
const { verifyToken } = require('../middleware/auth');
const { isUuid } = require('../services/uuid');
const visits = require('../services/visits');
const siteEvents = require('../services/siteEvents');

const router = express.Router();

// ─── POST /api/visits ─────────────────────────────────────────────────────────

// Page vue (#311), envoyée par le client à chaque changement de page. Répond
// toujours 204 : le client n'a rien à en faire, et un échec ne doit pas le gêner.
const userAgentOf = (req) => String(req.get('user-agent') || '').slice(0, 400);

// Session facultative : seule la signature est vérifiée, pour relier la visite
// au compte dans les statistiques.
function userIdOf(req) {
  const header = req.get('authorization') || '';
  const user = header.startsWith('Bearer ') ? verifyToken(header.slice(7)) : null;
  return user && isUuid(user.id) ? user.id : null;
}

router.post('/', async (req, res) => {
  const userAgent = userAgentOf(req);
  const path = visits.cleanPath(req.body?.path);
  if (!path || visits.isBot(userAgent)) return res.status(204).end();

  try {
    await visits.recordVisit(query, {
      ip: req.ip,
      userAgent,
      path,
      referrer: req.body?.referrer,
      source: req.body?.source,
      userId: userIdOf(req),
      visitId: req.body?.visitId, // parcours (#368)
      seq: req.body?.seq,
    });
  } catch (err) {
    req.log.error({ code: err.code }, 'POST /visits');
  }
  res.status(204).end();
});

// ─── POST /api/visits/leave ───────────────────────────────────────────────────

// Temps passé sur une page (#368), envoyé en quittant la page (souvent par
// `navigator.sendBeacon`, sans en-tête d'authentification).
router.post('/leave', async (req, res) => {
  if (visits.isBot(userAgentOf(req))) return res.status(204).end();
  try {
    await visits.recordDuration(query, {
      visitId: req.body?.visitId, seq: req.body?.seq, durationMs: req.body?.durationMs,
    });
  } catch (err) {
    req.log.error({ code: err.code }, 'POST /visits/leave');
  }
  res.status(204).end();
});

// ─── POST /api/visits/events ──────────────────────────────────────────────────

// Action clé du visiteur (#368) : liste fermée, un nom inconnu est ignoré.
router.post('/events', async (req, res) => {
  const userAgent = userAgentOf(req);
  if (visits.isBot(userAgent)) return res.status(204).end();
  try {
    await siteEvents.recordEvent(query, {
      ip: req.ip,
      userAgent,
      visitId: req.body?.visitId,
      path: visits.cleanPath(req.body?.path),
      name: req.body?.name,
      props: req.body?.props,
      userId: userIdOf(req),
    });
  } catch (err) {
    req.log.error({ code: err.code }, 'POST /visits/events');
  }
  res.status(204).end();
});

module.exports = router;
