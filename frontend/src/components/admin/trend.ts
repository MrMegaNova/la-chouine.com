import type { Kpi } from '@/api/client';

// Tableau de bord (#363).
/** Évolution d'un chiffre sur la période précédente. */
export function trendOf(k: Kpi, { percent = true }: { percent?: boolean } = {}) {
  const diff = k.value - k.previous;
  const dir = diff > 0 ? 'up' as const : diff < 0 ? 'down' as const : 'flat' as const;
  const arrow = dir === 'up' ? '▲' : dir === 'down' ? '▼' : '=';
  if (dir === 'flat') return { dir, text: '= comme la période précédente' };
  if (!percent || k.previous === 0) {
    return { dir, text: `${arrow} ${diff > 0 ? '+' : '−'}${Math.abs(diff).toLocaleString('fr-FR')} sur la période précédente` };
  }
  const pct = Math.round((Math.abs(diff) / k.previous) * 100);
  return { dir, text: `${arrow} ${diff > 0 ? '+' : '−'}${pct} % sur la période précédente` };
}

