'use strict';

// ─── POST /api/reports ────────────────────────────────────────────────────────
// Signalement de l'adversaire de la partie en cours ou juste terminée (#360).
// Le serveur établit qui est signalé et pour quelle partie (chat temps réel) :
// le client n'envoie que le motif et ses précisions.

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const chatStore = require('../realtime/chatStore');
const moderation = require('../services/moderation');

const router = express.Router();

router.post('/', requireAuth, async (req, res) => {
  try {
    const peer = await chatStore.peerOf(req.user.id);
    const { id } = await moderation.createReport({
      reporterId: req.user.id, peer, reason: req.body?.reason, comment: req.body?.comment,
    });
    req.log.info({ reportId: id }, 'signalement reçu');
    res.status(201).json({ id });
  } catch (err) {
    if (err instanceof moderation.ModerationError) return res.status(err.status).json({ error: err.message });
    req.log.error({ err }, 'POST /reports');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

module.exports = router;
