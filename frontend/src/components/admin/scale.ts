// Échelles et couleurs des graphiques du tableau de bord (#311).

// Couleurs validées sur le fond vert du site : contraste ≥ 3:1, séparation
// suffisante pour les daltonismes courants. Ordre fixe, jamais recyclé.
export const SERIES = ['#3987e5', '#d95926', '#199e70'] as const;

/** « 2026-11-06 » → « 06/11 ». */
export function shortDay(day: string): string {
  const [, m, d] = day.split('-');
  return `${d}/${m}`;
}

/** Haut d'axe arrondi (1, 2, 2,5 ou 5 × 10ⁿ), au moins 4. */
export function niceMax(max: number): number {
  if (max <= 4) return 4;
  const step = 10 ** Math.floor(Math.log10(max));
  for (const k of [1, 2, 2.5, 5, 10]) if (k * step >= max) return k * step;
  return 10 * step;
}

/** Durée lisible : « 45 min », « 2 h 05 ». */
export function formatDuration(minutes: number): string {
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}` : `${minutes} min`;
}

/** Pourcentage arrondi, ou null si rien à mesurer. */
export function percent(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 100) : null;
}

/** Opacité d'une case de la carte de chaleur : 0 si vide, puis de 0,15 à 1. */
export function heatAlpha(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  return Math.round((0.15 + 0.85 * Math.min(1, value / max)) * 100) / 100;
}

/** Durée courte lisible (#368) : « 45 s », « 2 min 05 », « 1 h 02 ». */
export function formatSeconds(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')}`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
}
