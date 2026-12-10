// Parcours des visiteurs (#368) : identifiant de visite, temps passé par page,
// actions clés. Pas de cookie : l'identifiant vit dans `sessionStorage`, oublié
// à la fermeture de l'onglet. Rien n'est envoyé si le visiteur refuse la mesure
// (Do Not Track, Global Privacy Control : voir `trackingRefused`).

import { useAuthStore } from '@/store/authStore';

const STORAGE_KEY = 'chouine.visit';

/** Noms d'événements acceptés par le serveur (`services/siteEvents.js`). */
export type EventName =
  | 'home_click' | 'game_start' | 'game_end' | 'game_abandon'
  | 'queue_join' | 'match_found' | 'queue_leave'
  | 'signup_start' | 'signup_done' | 'rules_open' | 'js_error';
export type EventProps = Record<string, string | number | boolean | null | undefined>;

interface Visit { id: string; seq: number }
let memory: Visit | null = null; // si `sessionStorage` est indisponible

function randomId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function readVisit(): Visit | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    const [id, seq] = raw?.split(':') ?? [];
    return id && /^[0-9a-f]{16}$/.test(id) && /^\d+$|^-1$/.test(seq ?? '') ? { id, seq: Number(seq) } : null;
  } catch {
    return memory; // stockage refusé : la visite ne vit qu'en mémoire
  }
}

function writeVisit(visit: Visit) {
  memory = visit;
  try { sessionStorage.setItem(STORAGE_KEY, `${visit.id}:${visit.seq}`); } catch { /* stockage refusé */ }
}

/** Identifiant de la visite en cours (créé au besoin). */
export function visitId(): string {
  const visit = readVisit();
  if (visit) return visit.id;
  const fresh = { id: randomId(), seq: -1 };
  writeVisit(fresh);
  return fresh.id;
}

/** Rang de la page suivante dans la visite (0 pour la première). */
export function nextPage(): Visit {
  const current = readVisit() ?? { id: randomId(), seq: -1 };
  const next = { id: current.id, seq: current.seq + 1 };
  writeVisit(next);
  return next;
}

/** Envoi qui survit au départ de la page (`keepalive`), sans attendre de réponse. */
export function post(path: string, body: unknown, token?: string | null) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    fetch(`/api${path}`, { method: 'POST', headers, body: JSON.stringify(body), keepalive: true })
      .catch(() => { /* la mesure ne doit jamais gêner le visiteur */ });
  } catch { /* idem */ }
}

/**
 * Le visiteur refuse-t-il la mesure d'audience ? Réglage « Ne pas me suivre »
 * ou Global Privacy Control du navigateur (annoncé sur la page Confidentialité).
 */
export function trackingRefused(nav: Navigator = navigator): boolean {
  const n = nav as Navigator & { globalPrivacyControl?: boolean; msDoNotTrack?: string };
  return n.globalPrivacyControl === true || n.doNotTrack === '1' || n.msDoNotTrack === '1';
}

/** Action clé du visiteur. Sans effet si la mesure est refusée ou hors navigateur. */
export function trackEvent(name: EventName, props: EventProps = {}) {
  if (typeof window === 'undefined' || trackingRefused()) return;
  post('/visits/events', { visitId: visitId(), path: window.location.pathname, name, props },
    useAuthStore.getState().token);
}

/**
 * Temps passé sur la page, page visible seulement (un onglet en arrière-plan
 * ne compte pas). Envoyé à chaque fois que la page est masquée ou quittée : le
 * serveur garde la plus grande valeur.
 */
export class PageTimer {
  private visibleMs = 0;
  private since: number | null = null;
  private readonly visit: Visit;
  private readonly now: () => number;
  private readonly send: (visit: Visit, ms: number) => void;

  constructor(visit: Visit, visible: boolean, send: (visit: Visit, ms: number) => void, now = () => Date.now()) {
    this.visit = visit;
    this.send = send;
    this.now = now;
    if (visible) this.since = now();
  }

  /** Temps visible cumulé, en millisecondes. */
  elapsed(): number {
    return this.visibleMs + (this.since === null ? 0 : this.now() - this.since);
  }

  hide() {
    if (this.since === null) return;
    this.visibleMs = this.elapsed();
    this.since = null;
    this.flush();
  }

  show() {
    if (this.since === null) this.since = this.now();
  }

  /** Fin de la page (changement de page ou départ) : envoi définitif. */
  stop() {
    this.visibleMs = this.elapsed();
    this.since = null;
    this.flush();
  }

  private flush() {
    if (this.visibleMs > 0) this.send(this.visit, Math.round(this.visibleMs));
  }
}

export const sendDuration = (visit: Visit, durationMs: number) =>
  post('/visits/leave', { visitId: visit.id, seq: visit.seq, durationMs });
