// Actions de jeu (#368), déduites des transitions des stores sans toucher à leur
// logique : partie lancée, finie, abandonnée ; file d'attente rejointe, quittée,
// adversaire trouvé. Chaque `watch*` rend sa fonction de désabonnement.

import { useEffect } from 'react';
import type { GameState } from '@/game/types';
import { useGameStore } from '@/store/gameStore';
import { useOnlineStore } from '@/store/onlineStore';
import { trackEvent, trackingRefused, type EventName, type EventProps } from './journey';

type Track = (name: EventName, props?: EventProps) => void;
type Listen = (fn: () => void) => () => void;

const seconds = (since: number, now: number) => Math.max(0, Math.round((now - since) / 1000));
const isOver = (g: GameState) => g.scores.some(s => s >= g.target);

/** Départ de la page (onglet fermé, autre site) : `pagehide`. */
const onPageHide: Listen = (fn) => {
  window.addEventListener('pagehide', fn);
  return () => window.removeEventListener('pagehide', fn);
};

/** Parties contre l'ordinateur ou entre amis sur le même appareil. */
export function watchLocalGames(
  store: Pick<typeof useGameStore, 'subscribe' | 'getState'> = useGameStore,
  track: Track = trackEvent,
  listenLeave: Listen = onPageHide,
  now = () => Date.now(),
) {
  let startedAt = 0;
  let running = false; // match commencé, ni fini ni abandonné

  // Niveau de l'ordinateur : seulement contre l'IA (#368).
  const base = (g: GameState) => ({ mode: g.mode, variant: g.variant, ...(g.mode === 'ai' ? { difficulty: g.diff } : {}) });
  const abandon = (g: GameState, how: 'quit' | 'leave') => {
    running = false;
    track('game_abandon', { ...base(g), hand: g.handNo, phase: g.phase, how, elapsedS: seconds(startedAt, now()) });
  };

  const unsubscribe = store.subscribe((s, prev) => {
    const g = s.game;
    const p = prev.game;
    if (g === p) return;
    // Nouveau match : coupe au tout début, en venant d'autre chose.
    if (g && g.handNo === 0 && g.phase === 'cut' && !(p && p.handNo === 0 && p.phase === 'cut')) {
      if (running && p) abandon(p, 'quit');
      running = true;
      startedAt = now();
      track('game_start', { ...base(g), players: g.playerCount });
      return;
    }
    if (g && running && isOver(g)) {
      running = false;
      const won = g.scores[0] >= g.target;
      track('game_end', { ...base(g), result: won ? 'win' : 'loss', hands: g.handNo, elapsedS: seconds(startedAt, now()) });
      return;
    }
    if (!g && p && running) abandon(p, 'quit');
  });

  const stopLeave = listenLeave(() => {
    const g = store.getState().game;
    if (g && running) abandon(g, 'leave');
  });

  return () => { unsubscribe(); stopLeave(); };
}

/** File d'attente et parties en ligne. */
export function watchOnline(
  store: Pick<typeof useOnlineStore, 'subscribe' | 'getState'> = useOnlineStore,
  track: Track = trackEvent,
  listenLeave: Listen = onPageHide,
  now = () => Date.now(),
) {
  let searchingSince: number | null = null;
  let playingSince: number | null = null;

  const unsubscribe = store.subscribe((s, prev) => {
    if (s.status === prev.status) return;
    const variant = s.variant;

    if (s.status === 'searching' && searchingSince === null) {
      searchingSince = s.searchStartedAt ?? now();
      track('queue_join', { variant });
    } else if (prev.status === 'searching' && searchingSince !== null) {
      const waitedS = seconds(searchingSince, now());
      if (s.status === 'found' || s.status === 'playing') track('match_found', { variant, waitedS });
      else track('queue_leave', { variant, waitedS, how: s.status === 'error' ? 'error' : 'cancel' });
      searchingSince = null;
    }

    if (s.status === 'playing' && playingSince === null) {
      playingSince = now();
      const g = s.game;
      track('game_start', { mode: 'online', variant: g?.variant ?? variant, players: g?.playerCount ?? 2, rated: s.gameRated ?? undefined });
    } else if (s.status === 'over' && playingSince !== null) {
      const g = s.game;
      const elapsedS = seconds(playingSince, now());
      playingSince = null;
      const won = s.forfeit ? s.forfeit.youWin : !!g && g.scores[g.viewPlayer] >= g.target;
      const result = s.cancelled ? 'cancelled' : won ? 'win' : 'loss';
      track('game_end', { mode: 'online', variant: g?.variant ?? variant, result, hands: g?.handNo, elapsedS });
      if (s.forfeit && !s.forfeit.youWin && s.forfeit.reason === 'abandon' && g) {
        track('game_abandon', { mode: 'online', variant: g.variant, hand: g.handNo, phase: g.phase, how: 'quit', elapsedS });
      }
    } else if (s.status === 'idle') {
      playingSince = null;
    }
  });

  const stopLeave = listenLeave(() => {
    const s = store.getState();
    if (s.status === 'searching' && searchingSince !== null) {
      track('queue_leave', { variant: s.variant, waitedS: seconds(searchingSince, now()), how: 'leave' });
      searchingSince = null;
    } else if (s.status === 'playing' && playingSince !== null && s.game) {
      const g = s.game;
      track('game_abandon', { mode: 'online', variant: g.variant, hand: g.handNo, phase: g.phase, how: 'leave', elapsedS: seconds(playingSince, now()) });
      playingSince = null;
    }
  });

  return () => { unsubscribe(); stopLeave(); };
}

// Erreurs JavaScript : quelques-unes par page chargée, pas un flot.
const MAX_ERRORS = 3;

function watchErrors(track: Track = trackEvent) {
  let sent = 0;
  const report = (message: string) => {
    if (sent >= MAX_ERRORS || !message) return;
    sent += 1;
    track('js_error', { message: message.slice(0, 160) });
  };
  const onError = (e: ErrorEvent) => report(e.message);
  const onRejection = (e: PromiseRejectionEvent) =>
    report(e.reason instanceof Error ? e.reason.message : String(e.reason ?? ''));
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  };
}

/** Branche le suivi des actions de jeu et des erreurs (#368), une fois dans `App`. */
export function useJourneyEvents() {
  useEffect(() => {
    if (trackingRefused()) return;
    const stops = [watchLocalGames(), watchOnline(), watchErrors()];
    return () => stops.forEach(stop => stop());
  }, []);
}
