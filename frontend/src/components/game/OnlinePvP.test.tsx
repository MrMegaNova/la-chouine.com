// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('@/api/client', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  usersApi: { invitation: vi.fn() },
}));

import { Waiting, INVITE_AFTER_S } from './OnlinePvP';
import { MatchProposalAlert } from './MatchProposal';
import type { MatchProposal } from '@/store/onlineStore';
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

describe('<Waiting> : jouer contre l’ordinateur en attendant (#367)', () => {
  const renderWith = (secondsAgo: number, extra: { onPlayAI?: () => void; proposal?: MatchProposal | null }) => render(
    <Waiting
      status="searching" opponent={null} error={null} rated={null}
      tournament={false} tournamentOver={false} onStandings={null}
      startedAt={Date.now() - secondsAgo * 1000} canInvite
      onCancel={() => {}} onHome={() => {}} {...extra}
    />,
  );

  it('propose de jouer ou d’inviter passé le seuil, dans un seul encart', async () => {
    const onPlayAI = vi.fn();
    renderWith(INVITE_AFTER_S + 1, { onPlayAI });
    expect(screen.getByRole('heading', { name: 'Personne pour le moment ?' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Jouer contre l’ordinateur' }));
    expect(onPlayAI).toHaveBeenCalledOnce();
    const invite = screen.getByRole('button', { name: 'Inviter quelqu’un' });
    await vi.waitFor(() => expect(invite).toBeEnabled());
    expect(screen.queryByLabelText('Votre lien')).not.toBeInTheDocument();
  });

  it('rien avant le seuil', () => {
    renderWith(INVITE_AFTER_S - 5, { onPlayAI: () => {} });
    expect(screen.queryByRole('button', { name: 'Jouer contre l’ordinateur' })).not.toBeInTheDocument();
  });

  it('adversaire trouvé qui termine sa partie : attente de sa confirmation', () => {
    renderWith(INVITE_AFTER_S + 20, {
      onPlayAI: () => {},
      proposal: { id: 'p', opponent: 'Bob', variant: 'classic', rated: true, deadline: Date.now() + 20000, confirm: false, accepted: true },
    });
    expect(screen.getByRole('heading', { name: /Adversaire trouvé/ })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/Bob termine une partie contre l’ordinateur/);
    expect(screen.queryByRole('button', { name: 'Jouer contre l’ordinateur' })).not.toBeInTheDocument();
  });
});

describe('<MatchProposalAlert> (#367)', () => {
  const proposal: MatchProposal = {
    id: 'p', opponent: 'Bob', variant: 'mondoubleau', rated: true, deadline: Date.now() + 24000, confirm: true, accepted: false,
  };

  it('pendant une partie contre l’ordinateur : rejoindre ou finir sa partie', () => {
    const onAccept = vi.fn();
    const onDecline = vi.fn();
    render(<MatchProposalAlert proposal={proposal} playingAI onAccept={onAccept} onDecline={onDecline} />);
    expect(screen.getByRole('alertdialog', { name: /Un adversaire est prêt/ })).toHaveAccessibleDescription(
      /Bob · partie classée, variante Mondoubleau\. Votre partie contre l’ordinateur sera abandonnée/,
    );
    expect(screen.getByLabelText('24 secondes pour répondre')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Rejoindre' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finir ma partie' }));
    expect(onAccept).toHaveBeenCalledOnce();
    expect(onDecline).toHaveBeenCalledOnce();
  });

  it('hors partie : refuser ; confirmation envoyée : plus de boutons', () => {
    const { rerender } = render(<MatchProposalAlert proposal={proposal} playingAI={false} onAccept={() => {}} onDecline={() => {}} />);
    expect(screen.getByRole('button', { name: 'Refuser' })).toBeInTheDocument();
    rerender(<MatchProposalAlert proposal={{ ...proposal, accepted: true }} playingAI={false} onAccept={() => {}} onDecline={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Rejoindre' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Connexion à la partie…');
  });
});
