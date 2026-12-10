import { describe, expect, it } from 'vitest';
import type { MeResponse } from '@/api/client';
import { hasPlayedBefore, markPlayed } from './firstGame';

// Toute première partie (#373).

function memoryStore(init: Record<string, string> = {}) {
  const data = { ...init };
  return {
    getItem: (k: string) => data[k] ?? null,
    setItem: (k: string, v: string) => { data[k] = v; },
    removeItem: (k: string) => { delete data[k]; },
  };
}
const user = (plays: number, local: number) =>
  ({ stats: { plays, wins: 0, losses: 0, local: { plays: local, wins: 0, losses: 0 } } }) as unknown as MeResponse;

describe('première partie (#373)', () => {
  it('visiteur sans rien : première partie, jusqu’à ce qu’il en lance une', () => {
    const store = memoryStore();
    expect(hasPlayedBefore({ user: null, loggedIn: false }, store)).toBe(false);
    markPlayed(store);
    expect(hasPlayedBefore({ user: null, loggedIn: false }, store)).toBe(true);
  });

  it('une partie d’invité en attente compte', () => {
    const store = memoryStore({
      'chouine-guest-matches': JSON.stringify([{ endedAt: Date.now(), payload: { players: [] } }]),
    });
    expect(hasPlayedBefore({ user: null, loggedIn: false }, store)).toBe(true);
  });

  it('compte : parties en ligne ou locales enregistrées', () => {
    const store = memoryStore();
    expect(hasPlayedBefore({ user: user(0, 0), loggedIn: true }, store)).toBe(false);
    expect(hasPlayedBefore({ user: user(2, 0), loggedIn: true }, store)).toBe(true);
    expect(hasPlayedBefore({ user: user(0, 1), loggedIn: true }, store)).toBe(true);
  });

  it('profil en cours de chargement : on suppose un habitué', () => {
    expect(hasPlayedBefore({ user: null, loggedIn: true }, memoryStore())).toBe(true);
  });

  it('stockage indisponible : première partie, sans erreur', () => {
    expect(hasPlayedBefore({ user: null, loggedIn: false }, null)).toBe(false);
    expect(() => markPlayed(null)).not.toThrow();
  });
});
