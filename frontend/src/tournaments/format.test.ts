import { describe, expect, it } from 'vitest';
import type { Tournament } from '@/api/client';
import { featured, formatCountdown, formatWhen, fromLocalInput, toLocalInput } from './format';

const base: Tournament = {
  id: 'a', title: 'T', variant: 'classic', startsAt: '2026-12-06T16:00:00.000Z', endsAt: '2026-12-06T17:30:00.000Z',
  durationMin: 90, weekly: false, status: 'scheduled', phase: 'upcoming', players: 0,
};

describe('mise en forme des tournois (#345)', () => {
  it('formate le compte à rebours', () => {
    expect(formatCountdown(-5)).toBe('0 s');
    expect(formatCountdown(12_000)).toBe('12 s');
    expect(formatCountdown(249_000)).toBe('4 min 09 s');
    expect(formatCountdown(65 * 60_000)).toBe('1 h 05 min');
    expect(formatCountdown((2 * 24 + 3) * 3600_000)).toBe('2 j 03 h');
  });

  it('donne la date à l’heure de Paris', () => {
    expect(formatWhen('2026-12-06T16:00:00Z')).toBe('dimanche 6 décembre à 17:00');
    expect(formatWhen('2026-07-05T16:00:00Z')).toBe('dimanche 5 juillet à 18:00');
  });

  it('met en avant le tournoi en cours, sinon le prochain de la semaine', () => {
    const now = Date.parse('2026-12-01T10:00:00Z');
    const later = { ...base, id: 'later', startsAt: '2026-12-20T16:00:00.000Z' };
    const soon = { ...base, id: 'soon', startsAt: '2026-12-03T16:00:00.000Z' };
    const sooner = { ...base, id: 'sooner', startsAt: '2026-12-02T16:00:00.000Z' };
    expect(featured([later], now)).toBeNull();
    expect(featured([later, soon, sooner], now)?.id).toBe('sooner');
    expect(featured([soon, { ...base, id: 'run', phase: 'running' }], now)?.id).toBe('run');
    expect(featured([{ ...base, phase: 'closing' }], now)).toBeNull();
  });

  it('convertit le champ date et heure', () => {
    const iso = fromLocalInput('2026-12-06T17:00');
    expect(iso).not.toBeNull();
    expect(toLocalInput(iso!)).toBe('2026-12-06T17:00');
    expect(fromLocalInput('')).toBeNull();
  });
});
