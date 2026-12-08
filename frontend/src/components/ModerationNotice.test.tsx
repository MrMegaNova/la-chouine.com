// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/api/client', () => ({ usersApi: { sanctionSeen: vi.fn(async () => ({ ok: true, data: { ok: true } })) } }));

import { usersApi, type MeResponse } from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import { ModerationNotice } from './ModerationNotice';

// Notification d'une décision de modération (#360).

function withNotice(kind: 'warning' | 'mute' | 'suspend', endsAt: string | null, message: string | null = null) {
  const refreshUser = vi.fn(async () => {});
  useAuthStore.setState({
    token: 'tok',
    user: {
      moderation: {
        suspended: kind === 'suspend', suspendedUntil: null, muted: kind === 'mute', mutedUntil: null,
        notices: [{ id: '7', kind, endsAt, message, createdAt: '2026-12-08T10:00:00Z' }],
      },
    } as unknown as MeResponse,
    refreshUser,
  });
  return refreshUser;
}

beforeEach(() => { useAuthStore.setState({ token: null, user: null }); });

describe('<ModerationNotice>', () => {
  it('rien sans notification', () => {
    const { container } = render(<ModerationNotice />);
    expect(container).toBeEmptyDOMElement();
  });

  it('suspension définitive : explication, message de l’admin, « J’ai compris » la marque lue', async () => {
    const user = userEvent.setup();
    const refreshUser = withNotice('suspend', null, 'Abandons répétés.');
    render(<ModerationNotice />);
    expect(screen.getByRole('alertdialog', { name: 'Jeu en ligne suspendu' })).toHaveTextContent('définitivement');
    expect(screen.getByText('Abandons répétés.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'J’ai compris' }));
    expect(usersApi.sanctionSeen).toHaveBeenCalledWith('7', 'tok');
    expect(refreshUser).toHaveBeenCalled();
  });

  it('chat coupé avec échéance', () => {
    withNotice('mute', '2026-12-15T10:00:00Z');
    render(<ModerationNotice />);
    expect(screen.getByRole('alertdialog', { name: 'Votre chat est coupé' })).toHaveTextContent('jusqu’au 15/12/2026');
  });
});
