'use strict';

const nodemailer = require('nodemailer');
const config = require('../config');
const { logger } = require('../logger');

const SMTP_CLIENT_NAME = 'la-chouine.com';

let _transport = null;

function getTransport() {
  if (!_transport) {
    const opts = {
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      // Sans ce nom, nodemailer annonce `[127.0.0.1]` depuis un conteneur.
      name: SMTP_CLIENT_NAME,
    };
    if (config.smtp.user && config.smtp.pass) {
      opts.auth = { user: config.smtp.user, pass: config.smtp.pass };
    }
    _transport = nodemailer.createTransport(opts);
  }
  return _transport;
}

/**
 * Envoie un email de vérification de compte.
 * @param {string} to      Adresse du destinataire
 * @param {string} token   Token de vérification (64 caractères hex)
 * @param {string} username Pseudo de l'utilisateur
 */
async function sendVerificationEmail(to, token, username) {
  const link = `${config.frontend.url}/verify-email?token=${token}`;
  const subject = 'Confirmez votre compte La Chouine';
  await getTransport().sendMail({
    from: config.smtp.from,
    to,
    subject,
    text: [
      `Bonjour ${username},`,
      '',
      'Merci de vous être inscrit sur la-chouine.com.',
      'Cliquez sur le lien suivant pour activer votre compte (valable 24 h) :',
      '',
      link,
      '',
      'Si vous n\'avez pas créé de compte, ignorez cet email.',
      '',
      '— L\'équipe La Chouine',
    ].join('\n'),
    html: htmlDocument(subject, `
      <p>Bonjour <strong>${escHtml(username)}</strong>,</p>
      <p>Merci de vous être inscrit sur <strong>la-chouine.com</strong>.<br>
      Cliquez sur le bouton ci-dessous pour activer votre compte (lien valable <strong>24&nbsp;h</strong>)&nbsp;:</p>
      <p style="margin:24px 0">
        <a href="${escHtml(link)}"
           style="background:#c9a14a;color:#16261d;padding:12px 24px;border-radius:8px;
                  text-decoration:none;font-weight:700">
          Confirmer mon compte
        </a>
      </p>
      <p style="font-size:13px;color:#666">
        Si vous n'avez pas créé de compte, ignorez cet email.
      </p>`),
  });
}

/**
 * Envoie un email de réinitialisation de mot de passe.
 */
async function sendPasswordResetEmail(to, token, username) {
  const link = `${config.frontend.url}/reset-password?token=${token}`;
  const subject = 'Réinitialisation de votre mot de passe La Chouine';
  await getTransport().sendMail({
    from: config.smtp.from,
    to,
    subject,
    text: [
      `Bonjour ${username},`,
      '',
      'Une demande de réinitialisation de mot de passe a été effectuée.',
      'Cliquez sur le lien suivant (valable 1 h) :',
      '',
      link,
      '',
      'Si vous n\'êtes pas à l\'origine de cette demande, ignorez cet email.',
      '',
      '— L\'équipe La Chouine',
    ].join('\n'),
    html: htmlDocument(subject, `
      <p>Bonjour <strong>${escHtml(username)}</strong>,</p>
      <p>Cliquez sur le bouton ci-dessous pour réinitialiser votre mot de passe
         (lien valable <strong>1&nbsp;h</strong>)&nbsp;:</p>
      <p style="margin:24px 0">
        <a href="${escHtml(link)}"
           style="background:#c9a14a;color:#16261d;padding:12px 24px;border-radius:8px;
                  text-decoration:none;font-weight:700">
          Réinitialiser mon mot de passe
        </a>
      </p>
      <p style="font-size:13px;color:#666">
        Si vous n'êtes pas à l'origine de cette demande, ignorez cet email.
      </p>`),
  });
}

const VARIANT_LABELS = { classic: 'classique', mondoubleau: 'Mondoubleau' };

/**
 * Rappel d'un tournoi auquel le joueur est inscrit (#345). Désactivable dans
 * le profil, dont le lien figure dans l'email.
 */
async function sendTournamentReminder(to, username, tournament) {
  const link = `${config.frontend.url}/tournois/${tournament.id}`;
  const profile = `${config.frontend.url}/profil`;
  const when = new Date(tournament.startsAt).toLocaleString('fr-FR', {
    timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
  });
  const variant = VARIANT_LABELS[tournament.variant] || tournament.variant;
  const subject = `Le tournoi « ${tournament.title} » commence bientôt`;
  await getTransport().sendMail({
    from: config.smtp.from,
    to,
    subject,
    text: [
      `Bonjour ${username},`,
      '',
      `Le tournoi « ${tournament.title} » (variante ${variant}, ${tournament.durationMin} min) commence ${when}.`,
      'Connectez-vous à l\'heure dite et cliquez sur « Jouer » dans la page du tournoi :',
      '',
      link,
      '',
      `Pour ne plus recevoir ces rappels : ${profile}`,
      '',
      '— L\'équipe La Chouine',
    ].join('\n'),
    html: htmlDocument(subject, `
      <p>Bonjour <strong>${escHtml(username)}</strong>,</p>
      <p>Le tournoi <strong>« ${escHtml(tournament.title)} »</strong> (variante ${escHtml(variant)},
         ${escHtml(tournament.durationMin)}&nbsp;min) commence <strong>${escHtml(when)}</strong>.</p>
      <p>Connectez-vous à l'heure dite et cliquez sur « Jouer » dans la page du tournoi&nbsp;:</p>
      <p style="margin:24px 0">
        <a href="${escHtml(link)}"
           style="background:#c9a14a;color:#16261d;padding:12px 24px;border-radius:8px;
                  text-decoration:none;font-weight:700">
          Voir le tournoi
        </a>
      </p>
      <p style="font-size:13px;color:#666">
        Vous recevez ce rappel car vous êtes inscrit à ce tournoi.
        <a href="${escHtml(profile)}">Désactiver les rappels</a> dans votre profil.
      </p>`),
  });
}

function htmlDocument(title, body) {
  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <title>${escHtml(title)}</title>
</head>
<body>${body}
</body>
</html>`;
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Loggue une erreur d'envoi de mail avec TOUT le détail SMTP utile au diagnostic.
 * Les erreurs nodemailer/SMTP portent l'info exploitable dans code / command /
 * responseCode / response — ne logger que `err.message` masque la vraie cause.
 * @param {string} context  Libellé du mail concerné (ex: « email de vérification »)
 * @param {Error}  err      L'erreur levée par sendMail()
 */
function logMailError(context, err) {
  const details = {
    message: err && err.message,
    code: err && err.code,                 // ex: EAUTH, ECONNECTION, ETIMEDOUT
    command: err && err.command,           // ex: AUTH LOGIN, CONN
    responseCode: err && err.responseCode, // code SMTP numérique (535, 550…)
    response: err && err.response,         // réponse texte du serveur SMTP
  };
  logger.error({ context, ...details }, 'Erreur envoi email');
}

/**
 * Vérifie au démarrage que la connexion SMTP est joignable et que les
 * identifiants sont valides. Loggue clairement le résultat (sans secret) pour
 * qu'un échec de configuration soit visible immédiatement dans les logs, sans
 * attendre qu'un utilisateur déclenche un envoi.
 * @returns {Promise<boolean>} true si le SMTP répond, false sinon
 */
async function verifyTransport() {
  const { host, port, secure } = config.smtp;
  try {
    await getTransport().verify();
    logger.info({ host, port, secure }, 'SMTP OK');
    return true;
  } catch (err) {
    logMailError(`vérification SMTP (${host}:${port} secure=${secure})`, err);
    return false;
  }
}

module.exports = {
  sendTournamentReminder,
  sendVerificationEmail,
  sendPasswordResetEmail,
  logMailError,
  verifyTransport,
};
