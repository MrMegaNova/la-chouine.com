'use strict';

// Contenu des emails transactionnels : nom annoncé au serveur SMTP et document
// HTML complet. Un faux transport capture les messages à la place de l'envoi réel.

const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const nodemailer = require('nodemailer');

let transportOptions;
let sentMessage;
let createTransportMock;
let sendVerificationEmail;
let sendPasswordResetEmail;
let sendTournamentAnnouncement;
let sendTournamentReminder;

before(() => {
  createTransportMock = mock.method(nodemailer, 'createTransport', (options) => {
    transportOptions = options;
    return { sendMail: async (message) => { sentMessage = message; } };
  });
  ({ sendVerificationEmail, sendPasswordResetEmail, sendTournamentAnnouncement, sendTournamentReminder } = require('../src/services/email'));
});

after(() => createTransportMock.mock.restore());

function assertCompleteHtml(html, subject) {
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<html lang="fr">/);
  assert.match(html, /<meta charset="utf-8">/);
  assert.ok(html.includes(`<title>${subject}</title>`), 'le titre reprend le sujet');
  assert.match(html, /<body>[\s\S]*<\/body>\s*<\/html>$/);
}

test('email de vérification : nom SMTP, HTML complet et pseudo échappé', async () => {
  await sendVerificationEmail('a@email.invalid', 'jeton', '<b>alice</b>');

  assert.equal(transportOptions.name, 'la-chouine.com');
  assertCompleteHtml(sentMessage.html, 'Confirmez votre compte La Chouine');
  assert.ok(sentMessage.html.includes('&lt;b&gt;alice&lt;/b&gt;'));
  assert.ok(!sentMessage.html.includes('<b>alice</b>'));
});

test('email de réinitialisation : HTML complet', async () => {
  await sendPasswordResetEmail('a@email.invalid', 'jeton', 'alice');

  assertCompleteHtml(sentMessage.html, 'Réinitialisation de votre mot de passe La Chouine');
});

const TOURNAMENT = { id: 'abc', title: 'Tournoi <du> dimanche', variant: 'classic', startsAt: '2026-12-13T17:00:00Z', durationMin: 60 };

test('annonce de tournoi : couleurs du site, date de Paris, lien du tournoi et du profil', async () => {
  await sendTournamentAnnouncement('a@email.invalid', 'alice', TOURNAMENT);

  assert.equal(sentMessage.subject, 'Nouveau tournoi : « Tournoi <du> dimanche », dimanche 13 décembre à 18:00');
  assertCompleteHtml(sentMessage.html, 'Nouveau tournoi : « Tournoi &lt;du&gt; dimanche », dimanche 13 décembre à 18:00');
  assert.match(sentMessage.html, /#0c2018/, 'bandeau vert du tapis');
  assert.match(sentMessage.html, /#c9a14a/, 'bouton doré');
  assert.ok(sentMessage.html.includes('Tournoi &lt;du&gt; dimanche'), 'titre échappé');
  assert.match(sentMessage.html, /\/tournois\/abc"/);
  assert.match(sentMessage.html, /\/profil"[^>]*>Ne plus recevoir ces annonces/);
  assert.match(sentMessage.text, /Pour ne plus recevoir ces annonces : .*\/profil/);
});

test('rappel de tournoi : même mise en page, lien pour désactiver les rappels', async () => {
  await sendTournamentReminder('a@email.invalid', 'alice', TOURNAMENT);

  assert.equal(sentMessage.subject, 'Le tournoi « Tournoi <du> dimanche » commence bientôt');
  assert.match(sentMessage.html, /#0c2018/);
  assert.match(sentMessage.html, />Désactiver les rappels</);
  assert.match(sentMessage.text, /commence dimanche 13 décembre à 18:00/);
});
