import { describe, expect, it } from 'vitest';
import { formatDuration, formatSeconds, heatAlpha, niceMax, percent, shortDay } from './scale';

describe('durée courte (#368)', () => {
  it('secondes, minutes, heures', () => {
    expect(formatSeconds(0)).toBe('0 s');
    expect(formatSeconds(44.6)).toBe('45 s');
    expect(formatSeconds(125)).toBe('2 min 05');
    expect(formatSeconds(3720)).toBe('1 h 02');
    expect(formatSeconds(-5)).toBe('0 s');
  });
});

describe('échelles du tableau de bord (#311)', () => {
  it('arrondit le haut de l’axe', () => {
    expect(niceMax(0)).toBe(4);
    expect(niceMax(3)).toBe(4);
    expect(niceMax(7)).toBe(10);
    expect(niceMax(12)).toBe(20);
    expect(niceMax(23)).toBe(25);
    expect(niceMax(480)).toBe(500);
    expect(niceMax(1000)).toBe(1000);
  });

  it('formate les jours', () => {
    expect(shortDay('2026-11-06')).toBe('06/11');
  });

  it('formate les durées (#346)', () => {
    expect(formatDuration(0)).toBe('0 min');
    expect(formatDuration(45)).toBe('45 min');
    expect(formatDuration(60)).toBe('1 h 00');
    expect(formatDuration(125)).toBe('2 h 05');
  });

  it('calcule un pourcentage, null sans dénominateur', () => {
    expect(percent(1, 3)).toBe(33);
    expect(percent(0, 4)).toBe(0);
    expect(percent(0, 0)).toBeNull();
  });

  it('dose l’intensité de la carte de chaleur', () => {
    expect(heatAlpha(0, 10)).toBe(0);
    expect(heatAlpha(5, 0)).toBe(0);
    expect(heatAlpha(1, 100)).toBeCloseTo(0.16);
    expect(heatAlpha(10, 10)).toBe(1);
    expect(heatAlpha(20, 10)).toBe(1);
  });
});
