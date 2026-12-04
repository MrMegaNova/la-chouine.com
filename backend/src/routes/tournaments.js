'use strict';

// Tournois en ligne (#345). Lecture publique (page /tournois, pré-rendue) ;
// inscription avec une session. L'administration est dans routes/admin.js.

const express = require('express');
const { requireAuth, verifyToken, checkTokenVersion } = require('../middleware/auth');
const tournaments = require('../services/tournaments');

const router = express.Router();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Session facultative : un visiteur voit les tournois, un joueur connecté voit
// en plus s'il y est inscrit. Un jeton invalide ou révoqué est ignoré.
async function optionalUser(req) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const user = verifyToken(header.slice(7));
  if (!user) return null;
  try { return (await checkTokenVersion(user)) ? user : null; } catch { return null; }
}

// Le classement public n'expose que le pseudo et l'avatar ; l'id sert au lien
// vers le profil public, déjà accessible par la recherche.
const publicStanding = (s) => ({
  rank: s.rank, userId: s.userId, username: s.username, avatar: s.avatar,
  points: s.points, games: s.games, wins: s.wins, chouines: s.chouines,
});

// ─── GET /api/tournaments ─────────────────────────────────────────────────────

router.get('/', async (req, res) => {
  try {
    const user = await optionalUser(req);
    const data = await tournaments.list({ userId: user?.id ?? null });
    res.json({
      points: tournaments.POINTS,
      open: data.open,
      past: data.past.map(t => ({ ...t, podium: t.podium.map(publicStanding) })),
    });
  } catch (err) {
    req.log.error({ err }, 'GET /tournaments');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// ─── GET /api/tournaments/:id ─────────────────────────────────────────────────

router.get('/:id', async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Tournoi introuvable.' });
  try {
    const user = await optionalUser(req);
    const t = await tournaments.get(req.params.id, { userId: user?.id ?? null });
    if (!t) return res.status(404).json({ error: 'Tournoi introuvable.' });
    res.json({ points: tournaments.POINTS, tournament: { ...t, standings: t.standings.map(publicStanding) } });
  } catch (err) {
    req.log.error({ err }, 'GET /tournaments/:id');
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// ─── POST / DELETE /api/tournaments/:id/registration ──────────────────────────

async function changeRegistration(req, res, fn) {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Tournoi introuvable.' });
  try {
    const r = await fn(req.params.id, req.user.id);
    if (r.error) return res.status(r.status).json({ error: r.error });
    res.status(204).end();
  } catch (err) {
    req.log.error({ err }, 'inscription tournoi');
    res.status(500).json({ error: 'Erreur interne.' });
  }
}

router.post('/:id/registration', requireAuth, (req, res) => changeRegistration(req, res, tournaments.register));
router.delete('/:id/registration', requireAuth, (req, res) => changeRegistration(req, res, tournaments.unregister));

module.exports = router;
