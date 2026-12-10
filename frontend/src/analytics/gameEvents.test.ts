import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import type { GameState } from '@/game/types';
import { watchLocalGames, watchOnline } from './gameEvents';

// Stores factices : seules les transitions comptent.
type Local = { game: Partial<GameState> | null };
type Online = {
  status: string; variant: string; searchStartedAt: number | null; gameRated: boolean | null;
  game: Partial<GameState> | null; forfeit: { youWin: boolean; reason: string; by: number } | null; cancelled: boolean;
};

function setup<S>(initial: S, watch: (store: never, track: never, listen: never, now: () => number) => () => void) {
  const store = createStore<S>(() => initial);
  const track = vi.fn();
  let leave = () => {};
  const listen = (fn: () => void) => { leave = fn; return () => {}; };
  const clock = { t: 0 };
  const stop = watch(store as never, track as never, listen as never, () => clock.t);
  return { store, track, clock, leave: () => leave(), stop };
}

const match = (over: Partial<GameState> = {}): Partial<GameState> => ({
  mode: 'ai', variant: 'classic', diff: 'easy', playerCount: 2, target: 3, scores: [0, 0], handNo: 0, phase: 'cut', viewPlayer: 0, ...over,
});

describe('parties locales (#368)', () => {
  it('début, puis fin du match avec le résultat', () => {
    const { store, track, clock } = setup<Local>({ game: null }, watchLocalGames as never);
    store.setState({ game: match() });
    store.setState({ game: match({ cut: undefined }) }); // un tirage de coupe : pas un nouveau match
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenLastCalledWith('game_start', { mode: 'ai', variant: 'classic', difficulty: 'easy', players: 2 });
    clock.t = 600_000;
    store.setState({ game: match({ handNo: 4, phase: 'final', scores: [3, 1] }) });
    expect(track).toHaveBeenLastCalledWith('game_end', { mode: 'ai', variant: 'classic', difficulty: 'easy', result: 'win', hands: 4, elapsedS: 600 });
    store.setState({ game: null }); // « Accueil » après la fin : pas un abandon
    expect(track).toHaveBeenCalledTimes(2);
  });

  it('bouton Quitter en pleine partie : abandon, avec la main en cours', () => {
    const { store, track, clock } = setup<Local>({ game: null }, watchLocalGames as never);
    store.setState({ game: match({ mode: 'friend', variant: 'mondoubleau' }) });
    store.setState({ game: match({ mode: 'friend', variant: 'mondoubleau', handNo: 2, phase: 'draw', scores: [1, 0] }) });
    clock.t = 95_000;
    store.setState({ game: null });
    expect(track).toHaveBeenLastCalledWith('game_abandon',
      { mode: 'friend', variant: 'mondoubleau', hand: 2, phase: 'draw', how: 'quit', elapsedS: 95 });
  });

  it('départ du site en pleine partie : abandon « leave », une seule fois', () => {
    const { store, track, leave } = setup<Local>({ game: null }, watchLocalGames as never);
    store.setState({ game: match() });
    leave();
    leave();
    expect(track.mock.calls.filter(c => c[0] === 'game_abandon')).toEqual([
      ['game_abandon', { mode: 'ai', variant: 'classic', difficulty: 'easy', hand: 0, phase: 'cut', how: 'leave', elapsedS: 0 }],
    ]);
  });

  it('relancer un match en cours compte l’abandon du précédent', () => {
    const { store, track } = setup<Local>({ game: null }, watchLocalGames as never);
    store.setState({ game: match() });
    store.setState({ game: match({ handNo: 1, phase: 'draw' }) });
    store.setState({ game: match() });
    expect(track.mock.calls.map(c => c[0])).toEqual(['game_start', 'game_abandon', 'game_start']);
  });
});

describe('file d’attente et parties en ligne (#368)', () => {
  const idle: Online = {
    status: 'idle', variant: 'classic', searchStartedAt: null, gameRated: null, game: null, forfeit: null, cancelled: false,
  };

  it('recherche, adversaire trouvé, partie jouée et gagnée', () => {
    const { store, track, clock } = setup<Online>(idle, watchOnline as never);
    store.setState({ status: 'searching', searchStartedAt: 1000 });
    clock.t = 46_000;
    store.setState({ status: 'found' });
    clock.t = 50_000;
    store.setState({ status: 'playing', gameRated: true, game: match({ mode: 'online', handNo: 0 }) });
    clock.t = 650_000;
    store.setState({ status: 'over', game: match({ mode: 'online', handNo: 3, viewPlayer: 1, scores: [1, 3] }) });
    expect(track.mock.calls).toEqual([
      ['queue_join', { variant: 'classic' }],
      ['match_found', { variant: 'classic', waitedS: 45 }],
      ['game_start', { mode: 'online', variant: 'classic', players: 2, rated: true }],
      ['game_end', { mode: 'online', variant: 'classic', result: 'win', hands: 3, elapsedS: 600 }],
    ]);
  });

  it('recherche annulée, puis site quitté pendant une recherche', () => {
    const { store, track, clock, leave } = setup<Online>(idle, watchOnline as never);
    clock.t = 0;
    store.setState({ status: 'searching', searchStartedAt: 0 });
    clock.t = 30_000;
    store.setState({ status: 'idle' });
    store.setState({ status: 'searching', searchStartedAt: 30_000 });
    clock.t = 150_000;
    leave();
    expect(track.mock.calls.filter(c => c[0] === 'queue_leave')).toEqual([
      ['queue_leave', { variant: 'classic', waitedS: 30, how: 'cancel' }],
      ['queue_leave', { variant: 'classic', waitedS: 120, how: 'leave' }],
    ]);
  });

  it('abandon en partie en ligne : défaite et abandon', () => {
    const { store, track } = setup<Online>(idle, watchOnline as never);
    store.setState({ status: 'playing', game: match({ mode: 'online', handNo: 2, phase: 'draw' }) });
    store.setState({
      status: 'over', forfeit: { youWin: false, reason: 'abandon', by: 0 },
      game: match({ mode: 'online', handNo: 2, phase: 'draw', scores: [1, 2] }),
    });
    expect(track.mock.calls.map(c => [c[0], c[1].result ?? c[1].how])).toEqual([
      ['game_start', undefined], ['game_end', 'loss'], ['game_abandon', 'quit'],
    ]);
  });

  it('une reconnexion ne compte pas une nouvelle partie', () => {
    const { store, track } = setup<Online>(idle, watchOnline as never);
    store.setState({ status: 'playing', game: match({ mode: 'online' }) });
    store.setState({ status: 'error' });
    store.setState({ status: 'playing' });
    expect(track.mock.calls.filter(c => c[0] === 'game_start')).toHaveLength(1);
  });
});
