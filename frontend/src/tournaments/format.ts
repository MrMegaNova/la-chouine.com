import type { Tournament, TournamentPhase } from '@/api/client';

// Mise en forme des tournois (#345) : pur, sans accès au navigateur (la page
// /tournois est pré-rendue).

export const VARIANT_LABELS: Record<Tournament['variant'], string> = {
  classic: 'Classique',
  mondoubleau: 'Mondoubleau',
};

export const PHASE_LABELS: Record<TournamentPhase, string> = {
  upcoming: 'À venir',
  running: 'En cours',
  closing: 'Dernières parties',
  finished: 'Terminé',
  cancelled: 'Annulé',
};

/** « 2 j 03 h », « 1 h 05 min », « 4 min 09 s », « 12 s ». */
export function formatCountdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, '0');
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} j ${pad(h)} h`;
  if (h > 0) return `${h} h ${pad(m)} min`;
  if (m > 0) return `${m} min ${pad(s % 60)} s`;
  return `${s} s`;
}

/** « dimanche 6 décembre à 17:00 », à l'heure de Paris (indépendant de la version d'ICU). */
export function formatWhen(iso: string): string {
  const parts = new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  return `${get('weekday')} ${get('day')} ${get('month')} à ${get('hour')}:${get('minute')}`;
}

/** Tournoi à mettre en avant : celui en cours, sinon le prochain dans les 7 jours. */
export function featured(list: Tournament[], now: number): Tournament | null {
  const running = list.find(t => t.phase === 'running');
  if (running) return running;
  const soon = list
    .filter(t => t.phase === 'upcoming' && Date.parse(t.startsAt) - now <= 7 * 24 * 3600 * 1000)
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  return soon[0] ?? null;
}

/** Date ISO → valeur d'un champ `datetime-local` (heure locale du navigateur). */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Valeur d'un champ `datetime-local` → date ISO, ou null si invalide. */
export function fromLocalInput(value: string): string | null {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
