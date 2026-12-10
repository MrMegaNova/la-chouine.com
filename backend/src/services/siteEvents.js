'use strict';

// Actions clés des visiteurs (#368) : partie lancée, finie, abandonnée, file
// d'attente, inscription… Liste FERMÉE : un nom inconnu est ignoré, et chaque
// propriété est vérifiée (valeurs permises ou entier borné). Rien d'autre n'est
// gardé, pour ne jamais stocker de donnée libre envoyée par le navigateur.

const { visitorKey, deviceOf, cleanVisitId } = require('./visits');

/** Durée de conservation des événements, annoncée sur la page Confidentialité. */
const EVENT_RETENTION_DAYS = 395; // 13 mois

const oneOf = (...values) => (v) => (values.includes(v) ? v : undefined);
const int = (min, max) => (v) => (Number.isInteger(v) && v >= min && v <= max ? v : undefined);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
// Texte court, une ligne, sans caractères de contrôle (messages d'erreur).
const text = (max) => (v) => {
  if (typeof v !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex -- on retire justement les caractères de contrôle
  const clean = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
  return clean || undefined;
};

const MODE = oneOf('ai', 'friend', 'online');
const VARIANT = oneOf('classic', 'mondoubleau');
const PHASE = oneOf('cut', 'cutReveal', 'draw', 'final');
const SECONDS = int(0, 24 * 3600);
// Niveau de l'ordinateur (parties contre l'IA seulement).
const DIFFICULTY = oneOf('easy', 'normal', 'hard');
const METHOD = oneOf('email', 'google', 'facebook', 'apple');

const EVENTS = {
  // Bouton de l'accueil : jouer tout de suite, choisir les options, les règles.
  home_click: { target: oneOf('quick', 'options', 'rules', 'online') },
  game_start: { mode: MODE, variant: VARIANT, players: int(2, 4), rated: bool, difficulty: DIFFICULTY },
  game_end: { mode: MODE, variant: VARIANT, difficulty: DIFFICULTY, result: oneOf('win', 'loss', 'cancelled'), hands: int(1, 99), elapsedS: SECONDS },
  // `how` : bouton « quitter » ou départ du site (onglet fermé, autre site).
  game_abandon: { mode: MODE, variant: VARIANT, difficulty: DIFFICULTY, hand: int(0, 99), phase: PHASE, how: oneOf('quit', 'leave'), elapsedS: SECONDS },
  queue_join: { variant: VARIANT },
  match_found: { variant: VARIANT, waitedS: SECONDS },
  queue_leave: { variant: VARIANT, waitedS: SECONDS, how: oneOf('cancel', 'error', 'leave') },
  signup_start: {},
  signup_done: { method: METHOD },
  rules_open: { where: oneOf('page', 'game') },
  js_error: { message: text(160) },
};

/**
 * Événement nettoyé : `{ name, props }` ne gardant que les propriétés connues
 * et valides, ou `null` si le nom n'est pas dans la liste.
 */
function cleanEvent(name, props) {
  if (typeof name !== 'string' || !Object.hasOwn(EVENTS, name)) return null;
  const schema = EVENTS[name];
  const source = props && typeof props === 'object' && !Array.isArray(props) ? props : {};
  const clean = {};
  for (const [key, check] of Object.entries(schema)) {
    const value = check(source[key]);
    if (value !== undefined) clean[key] = value;
  }
  return { name, props: clean };
}

async function recordEvent(query, { ip, userAgent, visitId, path, name, props, userId }, now = new Date()) {
  const event = cleanEvent(name, props);
  if (!event) return false;
  const day = now.toISOString().slice(0, 10);
  await query(
    `INSERT INTO site_events (created_at, visit_id, visitor_key, name, props, path, device, user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, (SELECT id FROM users WHERE id = $8::uuid))`,
    [now, cleanVisitId(visitId), visitorKey(ip, userAgent, day), event.name, JSON.stringify(event.props),
      path, deviceOf(userAgent), userId ?? null]
  );
  return true;
}

/** Efface les événements plus anciens que la durée de conservation. */
async function purgeOldEvents(query) {
  const { rowCount } = await query(
    `DELETE FROM site_events WHERE created_at < NOW() - make_interval(days => $1)`,
    [EVENT_RETENTION_DAYS]
  );
  return rowCount;
}

module.exports = { EVENTS, EVENT_RETENTION_DAYS, cleanEvent, recordEvent, purgeOldEvents };
