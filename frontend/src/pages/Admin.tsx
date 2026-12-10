import { useCallback, useEffect, useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { adminApi } from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import { OverviewTab } from '@/components/admin/overview';
import { AudienceTab, GamesTab, PlayersTab, SiteTab } from '@/components/admin/tabs';
import { TournamentsAdmin } from '@/components/admin/tournaments';
import { ReportsAdmin } from '@/components/admin/reports';
import { JourneysTab } from '@/components/admin/journeys';

// Tableau de bord administrateur (#311), en onglets (#363). L'accès est vérifié
// par le serveur ; cette page ne fait qu'afficher ses réponses (403 → message).
// Chaque onglet a son adresse (/admin/joueurs…) et ne charge que ses données ;
// la période vit dans l'adresse (?jours=30), commune aux onglets.

const PERIODS = [7, 30, 90, 365] as const;
const DEFAULT_DAYS = 30;

const ADMIN_TABS = [
  { slug: '', label: 'Accueil', period: true },
  { slug: 'joueurs', label: 'Joueurs', period: true },
  { slug: 'parties', label: 'Parties', period: true },
  { slug: 'moderation', label: 'Modération', period: false },
  { slug: 'tournois', label: 'Tournois', period: false },
  { slug: 'audience', label: 'Audience', period: true },
  { slug: 'parcours', label: 'Parcours', period: true },
  { slug: 'site', label: 'Site', period: false },
] as const;

function parseDays(raw: string | null): number {
  const n = Number(raw);
  return (PERIODS as readonly number[]).includes(n) ? n : DEFAULT_DAYS;
}

export default function Admin() {
  const token = useAuthStore(s => s.token);
  const isAdmin = useAuthStore(s => s.user?.isAdmin);
  const { tab = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const days = parseDays(params.get('jours'));
  const [reload, setReload] = useState(0);
  const [openReports, setOpenReports] = useState<number | null>(null);
  const [badgeTick, setBadgeTick] = useState(0);
  const refreshBadge = useCallback(() => setBadgeTick(n => n + 1), []);

  useEffect(() => {
    if (!token || isAdmin === false) return;
    let active = true;
    adminApi.reports('open', token).then(({ ok, data }) => { if (active && ok) setOpenReports(data.counts.open); });
    return () => { active = false; };
  }, [token, isAdmin, reload, badgeTick]);

  if (!token) {
    return (
      <div className="wrap" style={{ paddingTop: 40 }}>
        <p>Connectez-vous avec un compte administrateur. <Link to="/connexion">Se connecter</Link></p>
      </div>
    );
  }
  if (isAdmin === false) {
    return <div className="wrap" style={{ paddingTop: 40 }}><p className="form-error" role="alert">Cette page est réservée aux administrateurs.</p></div>;
  }

  const current = ADMIN_TABS.find(t => t.slug === tab);
  if (!current) return <Navigate to="/admin" replace />;

  // La période suit d'un onglet à l'autre, sauf la valeur par défaut (adresse courte).
  const query = days === DEFAULT_DAYS ? '' : `?jours=${days}`;
  const setDays = (d: number) => setParams(d === DEFAULT_DAYS ? {} : { jours: String(d) });
  const key = `${tab}-${days}-${reload}`; // remonte l'onglet : un chargement par période

  return (
    <div className="wrap admin" style={{ paddingTop: 32, paddingBottom: 60 }}>
      <div className="admin-head">
        <h1 className="section-title" style={{ margin: 0 }}>Tableau de bord</h1>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {current.period && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} role="group" aria-label="Période">
              {PERIODS.map(p => (
                <button key={p} className={`btn btn--sm ${p === days ? 'btn--gold' : 'btn--ghost'}`} onClick={() => setDays(p)} aria-pressed={p === days}>
                  {p === 365 ? '1 an' : `${p} j`}
                </button>
              ))}
            </div>
          )}
          <button className="btn btn--sm btn--ghost" onClick={() => setReload(r => r + 1)}>Actualiser</button>
        </div>
      </div>

      <nav className="admin-tabs" aria-label="Sections du tableau de bord">
        {ADMIN_TABS.map(t => (
          <Link key={t.slug} to={`/admin${t.slug ? `/${t.slug}` : ''}${query}`}
            className={`admin-tab ${t === current ? 'is-current' : ''}`} aria-current={t === current ? 'page' : undefined}>
            {t.label}
            {t.slug === 'moderation' && !!openReports && (
              <>
                <span className="admin-tab__badge" aria-hidden="true">{openReports}</span>
                {' '}<span className="sr-only">{openReports} signalement{openReports > 1 ? 's' : ''} ouvert{openReports > 1 ? 's' : ''}</span>
              </>
            )}
          </Link>
        ))}
      </nav>

      <div key={key} className="admin-tab-body">
        {tab === '' && <OverviewTab token={token} days={days} query={query} />}
        {tab === 'joueurs' && <PlayersTab token={token} days={days} />}
        {tab === 'parties' && <GamesTab token={token} days={days} />}
        {tab === 'moderation' && <ReportsAdmin token={token} onChange={refreshBadge} />}
        {tab === 'tournois' && <TournamentsAdmin token={token} />}
        {tab === 'audience' && <AudienceTab token={token} days={days} />}
        {tab === 'parcours' && <JourneysTab token={token} days={days} />}
        {tab === 'site' && <SiteTab token={token} />}
      </div>
    </div>
  );
}
