'use strict';

const { query: defaultQuery } = require('../db');

// Encart « Faites vivre la Chouine » de la page d'accueil (#364) : texte
// modifiable depuis l'administration. Chaque changement de texte crée une
// nouvelle version : l'encart réapparaît chez ceux qui l'avaient fermé, et les
// clics sont comptés pour la version affichée.

const LIMITS = { eyebrow: 40, headline: 90, body: 300 };
const DEFAULT_BANNER = Object.freeze({
  enabled: true,
  eyebrow: 'Faites vivre la Chouine',
  headline: 'Plus on est de joueurs, plus vite on trouve un adversaire.',
  body: 'Parlez-en autour de vous : famille, club, amis de la Vallée du Loir… '
    + 'La Chouine revit en ligne, aidez-nous à la faire connaître.',
});
const EVENTS = ['share', 'copy', 'close'];

class SettingsError extends Error {}

/** Encart courant ; le texte par défaut tant que rien n'a été enregistré. */
async function getBanner(query = defaultQuery) {
  const { rows } = await query(`SELECT value, updated_at FROM site_settings WHERE key = 'banner'`);
  if (!rows.length) return { ...DEFAULT_BANNER, version: 0, since: null };
  return { ...DEFAULT_BANNER, ...rows[0].value, since: rows[0].value.since ?? rows[0].updated_at };
}

function clean(input) {
  const out = { enabled: input?.enabled !== false };
  for (const [key, max] of Object.entries(LIMITS)) {
    const value = typeof input?.[key] === 'string' ? input[key].trim().replace(/\r\n?/g, '\n') : '';
    if (value.length > max) throw new SettingsError(`Texte trop long (${max} caractères au plus).`);
    out[key] = value;
  }
  if (!out.headline) throw new SettingsError('L’accroche est obligatoire.');
  return out;
}

/** Enregistre l'encart ; nouvelle version seulement si le texte change. */
async function saveBanner(input, adminId, query = defaultQuery) {
  const next = clean(input);
  const current = await getBanner(query);
  const changed = ['eyebrow', 'headline', 'body'].some(k => next[k] !== current[k]);
  const value = {
    ...next,
    version: changed ? current.version + 1 : current.version,
    since: changed || !current.since ? new Date().toISOString() : current.since,
  };
  await query(`
    INSERT INTO site_settings (key, value, updated_by) VALUES ('banner', $1, $2)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW(), updated_by = EXCLUDED.updated_by`,
  [JSON.stringify(value), adminId]);
  return getBanner(query);
}

/** Compte un clic (partage, copie, fermeture) pour la version affichée. */
async function recordEvent(kind, version, query = defaultQuery) {
  if (!EVENTS.includes(kind) || !Number.isInteger(version) || version < 0) return false;
  const current = await getBanner(query);
  if (version !== current.version) return false; // page ouverte avant un changement
  await query(`
    INSERT INTO banner_events (version, kind, count) VALUES ($1, $2, 1)
    ON CONFLICT (version, kind) DO UPDATE SET count = banner_events.count + 1`, [version, kind]);
  return true;
}

async function bannerStats(version, query = defaultQuery) {
  const { rows } = await query('SELECT kind, count FROM banner_events WHERE version = $1', [version]);
  const stats = { share: 0, copy: 0, close: 0 };
  for (const r of rows) stats[r.kind] = r.count;
  return stats;
}

/** Ce que la page d'accueil affiche : rien quand l'encart est masqué. */
function publicBanner(banner) {
  if (!banner.enabled) return { enabled: false };
  const { enabled, eyebrow, headline, body, version } = banner;
  return { enabled, eyebrow, headline, body, version };
}

module.exports = {
  DEFAULT_BANNER, LIMITS, SettingsError, getBanner, saveBanner, recordEvent, bannerStats, publicBanner,
};
