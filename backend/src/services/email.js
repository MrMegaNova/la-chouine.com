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

// Couleurs du site (frontend/src/styles/_variables.scss), écrites en dur : les
// messageries ignorent les variables CSS et les feuilles de style.
const BRAND = {
  felt: '#0c2018', felt2: '#123026', cream: '#f4ebd6', cream2: '#e7d9b6',
  gold: '#c9a14a', goldSoft: '#d9bd78', goldDeep: '#9c7a2c', ink: '#16261d', paper: '#f7f0df',
};
const SERIF = "Georgia,'Times New Roman',serif";
const SANS = 'Arial,Helvetica,sans-serif';

/** Date d'un tournoi en clair, heure de Paris : « dimanche 14 décembre à 18:00 ». */
function tournamentWhen(startsAt) {
  const d = new Date(startsAt);
  const day = d.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long' });
  const time = d.toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' });
  return `${day} à ${time}`;
}

/**
 * Corps HTML aux couleurs de La Chouine : bandeau vert, page crème, encadré du
 * tournoi, bouton doré, pied de page vert. Mise en page par tableaux, comprise
 * par toutes les messageries. Tous les textes passés sont déjà échappés.
 */
function brandedTournamentBody({ kicker, intro, tournament, after, button, footer }) {
  const variant = VARIANT_LABELS[tournament.variant] || tournament.variant;
  return `
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#e9e6df;padding:24px 0">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"
       style="max-width:560px;border:1px solid ${BRAND.goldDeep};border-radius:12px;overflow:hidden;font-family:${SANS}">
  <tr><td style="background:${BRAND.felt};padding:20px 28px;border-bottom:3px solid ${BRAND.gold}">
    <span style="font-family:${SERIF};font-weight:700;font-size:26px;color:${BRAND.goldSoft}">La Chouine</span>
    <span style="float:right;margin-top:9px;font-size:12px;letter-spacing:1px;text-transform:uppercase;color:${BRAND.cream2}">${kicker}</span>
  </td></tr>
  <tr><td style="background:${BRAND.paper};padding:26px 28px;color:${BRAND.ink};font-size:16px;line-height:1.5">
    ${intro}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0">
      <tr><td style="background:${BRAND.felt2};border-radius:10px;padding:16px 20px;color:${BRAND.cream}">
        <div style="font-family:${SERIF};font-weight:700;font-size:20px;color:${BRAND.goldSoft}">${escHtml(tournament.title)}</div>
        <div>${escHtml(tournamentWhen(tournament.startsAt))} · ${escHtml(tournament.durationMin)}&nbsp;min</div>
        <div style="color:${BRAND.cream2}">Variante ${escHtml(variant)} · format arène</div>
      </td></tr>
    </table>
    ${after}
    <p style="margin:22px 0">
      <a href="${escHtml(button.href)}"
         style="display:inline-block;background:${BRAND.gold};color:${BRAND.ink};padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:700">${button.label}</a>
    </p>
    <p style="margin:0">— L’équipe La Chouine</p>
  </td></tr>
  <tr><td style="background:${BRAND.felt};padding:14px 28px;font-size:13px;line-height:1.5;color:${BRAND.cream2}">${footer}</td></tr>
</table>
</td></tr>
</table>`;
}

/**
 * Annonce d'un nouveau tournoi, à tous les joueurs qui ne l'ont pas désactivée
 * (désactivable dans le profil, dont le lien figure dans l'email).
 */
async function sendTournamentAnnouncement(to, username, tournament) {
  const link = `${config.frontend.url}/tournois/${tournament.id}`;
  const profile = `${config.frontend.url}/profil`;
  const when = tournamentWhen(tournament.startsAt);
  const variant = VARIANT_LABELS[tournament.variant] || tournament.variant;
  const subject = `Nouveau tournoi : « ${tournament.title} », ${when}`;
  await getTransport().sendMail({
    from: config.smtp.from,
    to,
    subject,
    text: [
      `Bonjour ${username},`,
      '',
      'Un nouveau tournoi est annoncé sur La Chouine :',
      '',
      `${tournament.title}`,
      `${when} · ${tournament.durationMin} min`,
      `Variante ${variant} · format arène`,
      '',
      'Inscrivez-vous dès maintenant : vous recevrez un rappel une heure avant le début.',
      link,
      '',
      `Pour ne plus recevoir ces annonces : ${profile}`,
      '',
      '— L\'équipe La Chouine',
    ].join('\n'),
    html: htmlDocument(subject, brandedTournamentBody({
      kicker: 'Nouveau tournoi',
      intro: `<p style="margin:0 0 12px">Bonjour <strong>${escHtml(username)}</strong>,</p>
    <p style="margin:0">Un nouveau tournoi est annoncé sur La Chouine&nbsp;:</p>`,
      tournament,
      after: '<p style="margin:0">Inscrivez-vous dès maintenant&nbsp;: vous recevrez un rappel une heure avant le début.</p>',
      button: { href: link, label: 'Voir le tournoi et m’inscrire' },
      footer: `Vous recevez cet email parce que les annonces de tournois sont activées sur votre profil.
    <a href="${escHtml(profile)}" style="color:${BRAND.goldSoft}">Ne plus recevoir ces annonces</a>`,
    })),
  });
}

/**
 * Rappel d'un tournoi auquel le joueur est inscrit (#345). Désactivable dans
 * le profil, dont le lien figure dans l'email.
 */
async function sendTournamentReminder(to, username, tournament) {
  const link = `${config.frontend.url}/tournois/${tournament.id}`;
  const profile = `${config.frontend.url}/profil`;
  const when = tournamentWhen(tournament.startsAt);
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
    html: htmlDocument(subject, brandedTournamentBody({
      kicker: 'Rappel',
      intro: `<p style="margin:0 0 12px">Bonjour <strong>${escHtml(username)}</strong>,</p>
    <p style="margin:0">Le tournoi auquel vous êtes inscrit commence dans une heure&nbsp;:</p>`,
      tournament,
      after: '<p style="margin:0">Connectez-vous à l’heure dite et cliquez sur «&nbsp;Jouer&nbsp;» dans la page du tournoi.</p>',
      button: { href: link, label: 'Voir le tournoi' },
      footer: `Vous recevez ce rappel car vous êtes inscrit à ce tournoi.
    <a href="${escHtml(profile)}" style="color:${BRAND.goldSoft}">Désactiver les rappels</a> dans votre profil.`,
    })),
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
  sendTournamentAnnouncement,
  sendTournamentReminder,
  sendVerificationEmail,
  sendPasswordResetEmail,
  logMailError,
  verifyTransport,
};
