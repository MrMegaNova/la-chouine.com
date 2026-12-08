'use strict';

// ─── Filtre des messages du chat en partie (#360) ─────────────────────────────
// Module pur. Un message refusé n'est pas transmis ; le serveur prévient
// l'expéditeur et garde la tentative pour l'administrateur.
//
// Refusés :
//   - insultes, propos haineux ou menaçants : listes du filtre de pseudos (#72)
//     complétées ici ;
//   - liens, adresses email et numéros de téléphone (démarchage, contact hors
//     du site, harcèlement).
//
// Normalisation, pour déjouer les contournements courants :
//   - minuscules, accents retirés (« enculé » → « encule ») ;
//   - leetspeak replié dans les mots qui contiennent une lettre (« c0nnard ») ;
//   - lettres isolées recollées (« c o n n a r d », « c.o.n ») ;
//   - lettres répétées ramenées à deux puis à une (« connnnard », « cooon »).
// Les termes courts ne sont refusés que s'ils forment un MOT entier (« con »
// refusé, « contre » accepté) ; les longs, n'importe où dans un mot.
// La liste vit ici : amendable par PR.

const { BANNED_SUBSTRING, BANNED_EXACT } = require('./usernameFilter');

const MAX_LENGTH = 200;

const SUBSTRING = [
  ...BANNED_SUBSTRING,
  'abruti', 'imbecile', 'cretin', 'debile', 'attarde', 'gogol', 'mongol', 'triso',
  'tocard', 'bouffon', 'conard', 'enculer', 'pedophile', 'negre', 'bougnoul', 'youpin',
  'suicidetoi', 'jevaistetuer', 'jetetue', 'crevesalope',
].filter(w => w !== 'tamere'); // « ta mère » seul n'est pas une insulte : voir PHRASES

const EXACT = [
  ...BANNED_EXACT.filter(w => !['sex', 'anal', 'kill', 'viol'].includes(w)),
  'ftg', 'vtff', 'tgl', 'ptn', 'salop', 'connar', 'conar', 'idiot', 'idiote',
  'creve', 'crever', 'chier', 'pdd', 'enfoir', 'nazis',
];

// Expressions de plusieurs mots, cherchées dans le texte normalisé (mots séparés
// par une espace, lettres répétées ramenées à deux).
const PHRASES = [
  /\bta gueule\b/, /\bferme la$/, /\bnique ta\b/, /\bta race\b/,
  /\bfils de (pute|chien|chienne|salope)\b/, /\bva te faire\b/, /\bva (mourir|crever)\b/,
  /\bje vais te (tuer|buter|frapper|defoncer|retrouver)\b/,
  /\bsale (con|race|chien|chienne|arabe|noir|juif|pd|gros)\b/, /\b(pauvre|gros) (con|naze|merde)\b/,
];

const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '@': 'a', '$': 's', '!': 'i' };

const URL_RE = /(https?:\/\/|www\.)\S+|\b[a-z0-9-]{2,}\s?(\.|\(dot\)|\[dot\]|point)\s?(com|fr|net|org|io|be|ch|ca|eu|info|xyz|ly|gg|me|co|tv|app|link|site|online)\b/i;
const EMAIL_RE = /[^\s@]+\s?(@|\(at\)|\[at\]|arobase)\s?[^\s@]+\.[a-z]{2,}/i;
// Neuf chiffres ou plus, séparés ou non (téléphone) : un score n'en compte pas autant.
const PHONE_RE = /(?:\+?\d[\s.\-/]?){9,}/;

/** Texte nettoyé : espaces resserrés, caractères de contrôle retirés. */
function clean(text) {
  return String(text ?? '')
    // eslint-disable-next-line no-control-regex -- on retire justement les caractères de contrôle
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ')
    // Caractères invisibles (largeur nulle, sens d'écriture) : retirés, pour ne pas couper un mot.
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripAccents(s) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/œ/g, 'oe').replace(/æ/g, 'ae');
}

/** Mots normalisés du message (lettres isolées recollées). */
function words(text) {
  const raw = stripAccents(text.toLowerCase()).split(/[^a-z0-9@$!]+/).filter(Boolean);
  // Lettres isolées recollées d'abord (« c 0 n »), leetspeak replié ensuite.
  const glued = [];
  let run = '';
  for (const w of raw) {
    if (w.length === 1) { run += w; continue; }
    if (run) { glued.push(run); run = ''; }
    glued.push(w);
  }
  if (run) glued.push(run);
  return glued
    .map(w => (/[a-z]/.test(w) ? w.replace(/[0-9@$!]/g, c => LEET[c] ?? c) : w).replace(/[^a-z0-9]/g, ''))
    .filter(Boolean);
}

/** Variantes d'un mot : tel quel, lettres répétées ramenées à deux, puis à une. */
function variants(word) {
  const two = word.replace(/([a-z])\1{2,}/g, '$1$1');
  const one = word.replace(/([a-z])\1+/g, '$1');
  return [...new Set([word, two, one])];
}

function isInsulting(text) {
  const ws = words(text);
  for (const w of ws) {
    for (const v of variants(w)) {
      if (EXACT.includes(v)) return true;
      if (SUBSTRING.some(s => v.includes(s))) return true;
    }
  }
  const two = ws.map(w => w.replace(/([a-z])\1{2,}/g, '$1$1')).join(' ');
  const one = ws.map(w => w.replace(/([a-z])\1+/g, '$1')).join(' ');
  if (PHRASES.some(re => re.test(two) || re.test(one))) return true;
  // Mots coupés pour contourner (« conn ard ») : le texte sans espaces, termes longs seulement.
  const glued = ws.join('');
  return SUBSTRING.some(s => s.length >= 6 && glued.includes(s));
}

/**
 * @param {unknown} input  Texte reçu du client.
 * @returns {{ ok: true, text: string } | { ok: false, reason: 'empty'|'long'|'insult'|'link'|'contact', text: string }}
 */
function checkMessage(input) {
  const text = clean(input);
  if (!text) return { ok: false, reason: 'empty', text };
  if (text.length > MAX_LENGTH) return { ok: false, reason: 'long', text: text.slice(0, MAX_LENGTH) };
  if (EMAIL_RE.test(text) || PHONE_RE.test(text)) return { ok: false, reason: 'contact', text };
  if (URL_RE.test(text)) return { ok: false, reason: 'link', text };
  if (isInsulting(text)) return { ok: false, reason: 'insult', text };
  return { ok: true, text };
}

module.exports = { checkMessage, MAX_LENGTH };
