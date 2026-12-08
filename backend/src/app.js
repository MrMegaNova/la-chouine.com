'use strict';

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const pinoHttp = require('pino-http');
const config = require('./config');
const { logger, redact } = require('./logger');
const { authLimiter, apiLimiter, invitationLimiter, visitLimiter } = require('./middleware/rateLimiter');

const authRoutes    = require('./routes/auth');
const usersRoutes   = require('./routes/users');
const friendsRoutes = require('./routes/friends');
const gamesRoutes   = require('./routes/games');
const onlineRoutes  = require('./routes/online');
const invitationsRoutes = require('./routes/invitations');
const visitsRoutes  = require('./routes/visits');
const siteRoutes    = require('./routes/site');
const adminRoutes   = require('./routes/admin');
const tournamentsRoutes = require('./routes/tournaments');
const reportsRoutes = require('./routes/reports');

const app = express();

// ─── Sécurité ─────────────────────────────────────────────────────────────────

// Nombre de proxies de confiance (#144) : en prod, Traefik + nginx = 2 hops,
// sinon req.ip vaudrait l'IP de Traefik (rate-limiting par IP inopérant).
app.set('trust proxy', config.trustProxy);

app.use(helmet({
  contentSecurityPolicy: config.isProd ? undefined : false,
}));

app.use(cors({
  origin: config.isProd
    ? [config.frontend.url]
    : ['http://localhost:3000', 'http://localhost:5500', config.frontend.url],
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));

// ─── Journalisation des requêtes (#130) ──────────────────────────────────────
// Un log par requête (méthode, URL, statut, durée) avec id de corrélation ;
// redaction des en-têtes/corps sensibles. `req.log` est dispo dans les routes.
app.use(pinoHttp({
  logger,
  redact,
  // Le corps n'est pas loggé par défaut ; on garde un bruit minimal.
  autoLogging: { ignore: (req) => req.url === '/api/health' },
}));

// ─── Parsing ──────────────────────────────────────────────────────────────────

app.use(express.json({ limit: '64kb' }));

// ─── Routes ───────────────────────────────────────────────────────────────────

app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

app.use('/api/auth',    authLimiter, authRoutes);
app.use('/api/users',   apiLimiter,  usersRoutes);
app.use('/api/friends', apiLimiter,  friendsRoutes);
app.use('/api/games',   apiLimiter,  gamesRoutes);
app.use('/api/online',  apiLimiter,  onlineRoutes);
app.use('/api/invitations', invitationLimiter, invitationsRoutes);
app.use('/api/visits',  visitLimiter, visitsRoutes);
app.use('/api/site',    visitLimiter, siteRoutes); // encart de l'accueil (#364)
app.use('/api/admin',   apiLimiter,  adminRoutes);
app.use('/api/tournaments', apiLimiter, tournamentsRoutes);
app.use('/api/reports', apiLimiter, reportsRoutes); // signalements (#360)

// ─── 404 / erreur globale ─────────────────────────────────────────────────────

app.use((_req, res) => res.status(404).json({ error: 'Endpoint introuvable.' }));

app.use((err, req, res, _next) => {
  // Corps refusé par express.json (JSON illisible ou primitif, trop volumineux) :
  // erreur client, pas une panne serveur (#225).
  if (err.status >= 400 && err.status < 500)
    return res.status(err.status).json({ error: 'Requête invalide.' });
  (req.log || logger).error({ err }, 'Erreur non gérée');
  res.status(500).json({ error: 'Erreur interne du serveur.' });
});

module.exports = app;
