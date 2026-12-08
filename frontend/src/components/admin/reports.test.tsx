// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/api/client', () => ({
  adminApi: { reports: vi.fn(), report: vi.fn(), decide: vi.fn(), revokeSanction: vi.fn() },
}));

import { adminApi, type AdminReportDetail } from '@/api/client';
import { ReportsAdmin } from './reports';

// Signalements du tableau de bord (#360).

const mocked = <T,>(fn: T) => fn as unknown as ReturnType<typeof vi.fn>;
const item = {
  id: '12', reason: 'insultes' as const, comment: 'M’a insulté', status: 'open' as const, decision: null,
  createdAt: new Date().toISOString(), decidedAt: null,
  reported: { id: 'u-madi', username: 'Madi' }, reporter: { id: 'u-leo', username: 'Léo' },
};
const detail: AdminReportDetail = {
  ...item, decidedBy: null,
  game: {
    id: 'g1', variant: 'classic', rated: true, tournament: false, startedAt: '2026-12-07T20:40:00Z',
    endedAt: '2026-12-07T20:52:00Z', endReason: 'abandon',
    players: [{ userId: 'u-leo', username: 'Léo', score: 2, won: true }, { userId: 'u-madi', username: 'Madi', score: 1, won: false }],
  },
  messages: [
    { id: '1', senderId: 'u-leo', username: 'Léo', text: 'Bonne partie !', refused: null, at: '2026-12-07T20:40:00Z' },
    { id: '2', senderId: 'u-madi', username: 'Madi', text: 'c 0 n n a r d', refused: 'insult', at: '2026-12-07T20:48:00Z' },
  ],
  record: { onlineGames: 42, abandons: 6, timeouts: 3, chatMessages: 50, refusedMessages: 9, reportsReceived: 3, sanctions: [] },
  otherReports: [],
};

describe('<ReportsAdmin>', () => {
  it('liste, fiche d’analyse avec messages refusés, décision envoyée avec durée et message', async () => {
    const user = userEvent.setup();
    mocked(adminApi.reports).mockResolvedValue({ ok: true, data: { status: 'open', counts: { open: 1, closed: 0 }, reports: [item] } });
    mocked(adminApi.report).mockResolvedValue({ ok: true, data: detail });
    mocked(adminApi.decide).mockResolvedValue({ ok: true, data: { ok: true } });
    render(<ReportsAdmin token="tok" />);

    await user.click(await screen.findByRole('button', { name: /Madi/ }));
    expect(await screen.findByText(/Madi, signalé par Léo/)).toBeInTheDocument();
    expect(screen.getByText('c 0 n n a r d').tagName).toBe('S');
    expect(screen.getByText(/refusé : terme interdit/)).toBeInTheDocument();
    expect(screen.getByText('6 · 14 %')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText(/Durée/), '30d');
    await user.click(screen.getByRole('button', { name: 'Suspendre le compte' }));
    expect(adminApi.decide).toHaveBeenCalledWith('12',
      { action: 'suspend', duration: '30d', message: 'Propos insultants dans le chat.' }, 'tok');
  });
});
