import type { ReportReason } from '@/api/client';

// Motifs d'un signalement (#360), dans l'ordre de la fenêtre. Mêmes clés que
// REASONS dans backend/src/services/moderation.js.
export const REPORT_REASONS: [ReportReason, string][] = [
  ['insultes', 'Insultes ou propos grossiers'],
  ['harcelement', 'Harcèlement, menaces'],
  ['triche', 'Triche ou anti-jeu'],
  ['abandon', 'Abandon ou laisse filer le temps'],
  ['autre', 'Autre'],
];
