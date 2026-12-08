'use strict';

const express = require('express');
const settings = require('../services/siteSettings');

const router = express.Router();

// ─── GET /api/site/banner ─────────────────────────────────────────────────────
// Encart de la page d'accueil (#364), public.
router.get('/banner', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-cache');
    res.json(settings.publicBanner(await settings.getBanner()));
  } catch (err) {
    req.log.error({ err }, 'GET /site/banner');
    res.json({ enabled: false });
  }
});

// ─── POST /api/site/banner/events ─────────────────────────────────────────────
// Clic sur l'encart (partager, copier, fermer). Répond toujours 204.
router.post('/banner/events', async (req, res) => {
  try {
    await settings.recordEvent(String(req.body?.kind ?? ''), Number(req.body?.version));
  } catch (err) {
    req.log.error({ code: err.code }, 'POST /site/banner/events');
  }
  res.status(204).end();
});

module.exports = router;
