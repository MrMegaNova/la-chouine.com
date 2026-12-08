// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/api/client', () => ({
  siteApi: { banner: vi.fn(), event: vi.fn(async () => ({ ok: true, status: 204, data: {} })) },
  usersApi: { invitation: vi.fn() },
  visitsApi: { track: vi.fn() },
}));

import { siteApi, usersApi, type MeResponse } from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import { HomeBanner } from './HomeBanner';

// Encart de l'accueil (#364).
const mocked = <T,>(fn: T) => fn as unknown as ReturnType<typeof vi.fn>;
const BANNER = { enabled: true, version: 3, eyebrow: 'Faites vivre la Chouine', headline: 'Plus on est de joueurs…', body: 'Parlez-en.' };

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useAuthStore.setState({ token: null, user: null });
  mocked(siteApi.banner).mockResolvedValue({ ok: true, status: 200, data: BANNER });
  mocked(usersApi.invitation).mockResolvedValue({ ok: true, status: 200, data: { url: 'https://la-chouine.com/i/abc234', invitedCount: 2 } });
});

describe('<HomeBanner>', () => {
  it('visiteur : texte du serveur et adresse du site', async () => {
    render(<HomeBanner />);
    expect(await screen.findByRole('heading', { name: 'Plus on est de joueurs…' })).toBeInTheDocument();
    expect(screen.getByText('L’adresse du site')).toBeInTheDocument();
    expect(screen.getByText(/Avec un compte/)).toBeInTheDocument();
    expect(usersApi.invitation).not.toHaveBeenCalled();
  });

  it('joueur : lien d’invitation ; copie comptée', async () => {
    useAuthStore.setState({ token: 'tok', user: { id: 'u' } as MeResponse });
    const user = userEvent.setup(); // installe son propre presse-papiers : poser le nôtre après
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<HomeBanner />);
    expect(await screen.findByText('la-chouine.com/i/abc234')).toBeInTheDocument();
    expect(screen.getByText('2 amis invités inscrits')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copier le lien' }));
    expect(writeText).toHaveBeenCalledWith('https://la-chouine.com/i/abc234');
    expect(screen.getByRole('status')).toHaveTextContent('Lien copié.');
    expect(siteApi.event).toHaveBeenCalledWith('copy', 3);
  });

  it('fermé : reste masqué pour cette version, revient avec un nouveau texte', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<HomeBanner />);
    await user.click(await screen.findByRole('button', { name: 'Masquer l’encart' }));
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(siteApi.event).toHaveBeenCalledWith('close', 3);
    unmount();

    const again = render(<HomeBanner />);
    await vi.waitFor(() => expect(siteApi.banner).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    again.unmount();

    mocked(siteApi.banner).mockResolvedValue({ ok: true, status: 200, data: { ...BANNER, version: 4 } });
    render(<HomeBanner />);
    expect(await screen.findByRole('heading', { name: 'Plus on est de joueurs…' })).toBeInTheDocument();
  });

  it('masqué par l’administrateur : rien', async () => {
    mocked(siteApi.banner).mockResolvedValue({ ok: true, status: 200, data: { enabled: false } });
    const { container } = render(<HomeBanner />);
    await vi.waitFor(() => expect(siteApi.banner).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
