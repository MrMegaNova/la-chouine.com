// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextPage, PageTimer, visitId } from './journey';

describe('identifiant de visite (#368)', () => {
  beforeEach(() => sessionStorage.clear());

  it('est tiré une fois, gardé dans le stockage de session', () => {
    const id = visitId();
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(visitId()).toBe(id);
    expect(sessionStorage.getItem('chouine.visit')).toBe(`${id}:-1`);
  });

  it('numérote les pages de la visite à partir de 0', () => {
    const a = nextPage();
    const b = nextPage();
    expect(a.seq).toBe(0);
    expect(b).toEqual({ id: a.id, seq: 1 });
    expect(visitId()).toBe(a.id);
  });

  it('repart de zéro si le stockage contient autre chose', () => {
    sessionStorage.setItem('chouine.visit', 'n’importe quoi');
    expect(nextPage().seq).toBe(0);
  });
});

describe('temps passé sur une page (#368)', () => {
  const visit = { id: 'a'.repeat(16), seq: 2 };

  it('ne compte que le temps visible et envoie à chaque masquage', () => {
    let t = 1000;
    const send = vi.fn();
    const timer = new PageTimer(visit, true, send, () => t);
    t = 4000;
    timer.hide(); // 3 s visibles
    expect(send).toHaveBeenLastCalledWith(visit, 3000);
    t = 60_000; // onglet en arrière-plan : ne compte pas
    timer.show();
    t = 62_000;
    timer.stop();
    expect(send).toHaveBeenLastCalledWith(visit, 5000);
  });

  it('une page jamais affichée n’envoie rien', () => {
    let t = 0;
    const send = vi.fn();
    const timer = new PageTimer(visit, false, send, () => t);
    t = 10_000;
    timer.stop();
    expect(send).not.toHaveBeenCalled();
  });
});
