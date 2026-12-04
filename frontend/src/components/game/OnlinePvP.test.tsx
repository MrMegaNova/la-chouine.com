// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('@/api/client', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  usersApi: { invitation: vi.fn() },
}));

import { Waiting, INVITE_AFTER_S } from './OnlinePvP';
import { usersApi } from '@/api/client';
import { useAuthStore } from '@/store/authStore';

// Écran d'attente de la recherche d'adversaire : au-delà de INVITE_AFTER_S
// secondes sans adversaire, il propose le lien d'invitation (#354).

const mocked = <T,>(fn: T) => fn as unknown as ReturnType<typeof vi.fn>;

function renderWaiting(secondsAgo: number, canInvite = true) {
  return render(
    <Waiting
      status="searching" opponent={null} error={null} rated={null}
      tournament={false} tournamentOver={false} onStandings={null}
      startedAt={Date.now() - secondsAgo * 1000}
      canInvite={canInvite}
      onCancel={() => {}} onHome={() => {}}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ token: 't', user: null });
  mocked(usersApi.invitation).mockResolvedValue({ ok: true, status: 200, data: { url: 'https://la-chouine.com/i/k7m3qx', invitedCount: 0 } });
});

describe('<Waiting> : invitation quand la recherche s’éternise', () => {
  it('ne propose rien avant le seuil, ni ne demande le lien', () => {
    renderWaiting(INVITE_AFTER_S - 5);
    expect(screen.queryByText('Personne pour le moment ?')).not.toBeInTheDocument();
    expect(usersApi.invitation).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Annuler' })).toBeInTheDocument();
  });

  it('propose le lien d’invitation passé le seuil', async () => {
    renderWaiting(INVITE_AFTER_S + 1);
    expect(screen.getByText('Personne pour le moment ?')).toBeInTheDocument();
    expect(await screen.findByLabelText('Votre lien')).toHaveValue('la-chouine.com/i/k7m3qx');
    expect(screen.getByRole('button', { name: 'Copier le lien' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Annuler' })).toBeInTheDocument();
  });

  it('ne propose rien quand l’invitation est désactivée', () => {
    renderWaiting(INVITE_AFTER_S + 30, false);
    expect(screen.queryByText('Personne pour le moment ?')).not.toBeInTheDocument();
    expect(usersApi.invitation).not.toHaveBeenCalled();
  });
});
