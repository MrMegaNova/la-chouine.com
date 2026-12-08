'use strict';

// Filtre du chat en partie (#360) : module pur, sans base ni Redis.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { checkMessage } = require('../src/services/chatFilter');

const reason = (t) => { const r = checkMessage(t); return r.ok ? 'ok' : r.reason; };

test('messages courants acceptés, texte resserré', () => {
  for (const t of ['Bonne partie !', 'Bien joué', 'Merci', 'Une revanche ?', 'match nul !', '3-2 pour moi',
    'le 10 bat le roi', 'Concentre-toi', 'contre toi c’est dur', 'je vais te battre', 'ferme la porte',
    'fils de ma voisine', 'à demain', 'computer', 'Orbite', 'technique', 'Niconne', 'je joue le 7 puis le 8']) {
    assert.equal(reason(t), 'ok', t);
  }
  assert.deepEqual(checkMessage('  Bonne \n  partie  '), { ok: true, text: 'Bonne partie' });
});

test('insultes refusées, contournements compris', () => {
  for (const t of ['t es un con', 'CON', 'Enculé', 'c0nn4rd', 'c o n n a r d', 'c 0 n n 4 r d', 'c.o.n.n.a.r.d', 'connnnard', 'cooonnard',
    'conn ard', 'ta gueule', 'TA GUEULLLE', 'fils de pute', 'nique ta mère', 'sale race', 'gros con', 'ftg', 'pd',
    'je vais te tuer', 'va mourir', 'idiot', 'abruti']) {
    assert.equal(reason(t), 'insult', t);
  }
});

test('liens, emails et numéros de téléphone refusés', () => {
  for (const t of ['va sur www.site.com', 'https://x.io', 'monsite point com', 'chouine.fr']) assert.equal(reason(t), 'link', t);
  for (const t of ['écris-moi a@b.fr', 'moi (at) gmail.com', 'appelle 06 12 34 56 78', '+33612345678']) {
    assert.equal(reason(t), 'contact', t);
  }
});

test('vide, trop long, caractères invisibles', () => {
  assert.equal(reason('   '), 'empty');
  assert.equal(reason(null), 'empty');
  assert.equal(reason('a'.repeat(201)), 'long');
  assert.equal(reason('a'.repeat(200)), 'ok');
  assert.equal(reason('c​on'), 'insult');
});
