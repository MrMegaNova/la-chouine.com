// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

vi.mock('@/api/client', () => ({
  adminApi: {
    reports: vi.fn(), overview: vi.fn(), playersStats: vi.fn(), gamesStats: vi.fn(), audience: vi.fn(),
    site: vi.fn(), sanctions: vi.fn(), players: vi.fn(), saveBanner: vi.fn(),
  },
  tournamentsApi: { adminList: vi.fn(async () => ({ ok: true, status: 200, data: { tournaments: [] } })) },
}));

import { adminApi, type MeResponse } from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import Admin from './Admin';
import { trendOf } from '@/components/admin/trend';

// Tableau de bord en onglets (#363).

const mocked = <T,>(fn: T) => fn as unknown as ReturnType<typeof vi.fn>;
const ok = (data: unknown) => ({ ok: true, status: 200, data });

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="/admin/:tab?" element={<><Admin /><Where /></>} /></Routes>
    </MemoryRouter>,
  );
}

const overview = {
  days: 30, generatedAt: '2026-12-08T12:00:00Z', live: { online: 6, inGame: 2, inQueue: 1 },
  kpis: {
    activePlayers: { value: 23, previous: 20 }, onlineGames: { value: 142, previous: 131 },
    playMinutes: { value: 2280, previous: 2380 }, signups: { value: 11, previous: 8 },
  },
  todo: { openReports: 2, oldestReport: { username: 'Madi', createdAt: new Date().toISOString() }, tournament: null },
  daily: [{ day: '2026-12-08', activePlayers: 5, onlineGames: 7 }],
};

const TEXT = { eyebrow: 'Faites vivre la Chouine', headline: 'Plus on est de joueurs', body: 'Parlez-en.' };

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ token: 'tok', user: { isAdmin: true } as MeResponse });
  mocked(adminApi.reports).mockResolvedValue(ok({ status: 'open', counts: { open: 2, closed: 5 }, reports: [] }));
  mocked(adminApi.overview).mockResolvedValue(ok(overview));
  mocked(adminApi.site).mockResolvedValue(ok({
    server: { version: 'dev', commit: null, startedAt: '2026-12-08T10:00:00Z' },
    banner: {
      enabled: true, version: 1, since: '2026-11-26T10:00:00Z', ...TEXT, stats: { share: 9, copy: 4, close: 31 },
      defaults: TEXT, limits: { eyebrow: 40, headline: 90, body: 300 },
    },
  }));
});

describe('<Admin> en onglets', () => {
  it('accueil : à traiter, chiffres comparés, pastille des signalements', async () => {
    renderAt('/admin');
    expect(await screen.findByText('2 signalements ouverts', { selector: 'b' })).toBeInTheDocument();
    expect(screen.getByText('Aucun tournoi prévu')).toBeInTheDocument();
    expect(screen.getByText('▲ +15 % sur la période précédente')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /Modération.*2 signalements ouverts/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Accueil' })).toHaveAttribute('aria-current', 'page');
    expect(adminApi.audience).not.toHaveBeenCalled();
  });

  it('la période suit dans l’adresse et d’un onglet à l’autre ; Site sans période', async () => {
    const user = userEvent.setup();
    renderAt('/admin');
    await screen.findByText('2 signalements ouverts', { selector: 'b' });
    await user.click(screen.getByRole('button', { name: '7 j' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/admin?jours=7');
    expect(adminApi.overview).toHaveBeenLastCalledWith(7, 'tok');

    await user.click(screen.getByRole('link', { name: 'Site' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/admin/site?jours=7');
    expect(await screen.findByText(/Serveur/)).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Période' })).not.toBeInTheDocument();
  });

  it('onglet inconnu : retour à l’accueil', async () => {
    renderAt('/admin/nimporte');
    expect(await screen.findByText('2 signalements ouverts', { selector: 'b' })).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/admin$/);
  });

  it('compte sans droit : message, aucun appel', () => {
    useAuthStore.setState({ token: 'tok', user: { isAdmin: false } as MeResponse });
    renderAt('/admin');
    expect(screen.getByRole('alert')).toHaveTextContent('réservée aux administrateurs');
    expect(adminApi.overview).not.toHaveBeenCalled();
  });
});

describe('onglet Site : encart de l’accueil (#364)', () => {
  it('aperçu en direct, compteurs, enregistrement', async () => {
    mocked(adminApi.saveBanner).mockImplementation(async (b: typeof TEXT) => ok({ banner: { ...b, version: 2, since: '2026-12-08T12:00:00Z', stats: { share: 0, copy: 0, close: 0 } } }));
    const user = userEvent.setup();
    renderAt('/admin/site');
    const headline = await screen.findByLabelText(/Accroche/);
    expect(screen.getByText(/9 partages · 4 copies du lien · fermé 31 fois/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();

    await user.clear(headline);
    await user.type(headline, 'Tournoi dimanche');
    expect(screen.getByRole('heading', { name: 'Tournoi dimanche' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Visiteur' }));
    expect(screen.getByText('L’adresse du site')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(adminApi.saveBanner).toHaveBeenCalledWith({ enabled: true, ...TEXT, headline: 'Tournoi dimanche' }, 'tok');
    expect(await screen.findByText(/réapparaît chez ceux qui l’avaient fermé/)).toBeInTheDocument();
  });
});

describe('trendOf', () => {
  it('pourcentage, écart absolu sans base, égalité', () => {
    expect(trendOf({ value: 23, previous: 20 })).toEqual({ dir: 'up', text: '▲ +15 % sur la période précédente' });
    expect(trendOf({ value: 38, previous: 40 }).dir).toBe('down');
    expect(trendOf({ value: 3, previous: 0 }).text).toBe('▲ +3 sur la période précédente');
    expect(trendOf({ value: 11, previous: 8 }, { percent: false }).text).toBe('▲ +3 sur la période précédente');
    expect(trendOf({ value: 5, previous: 5 }).dir).toBe('flat');
  });
});
