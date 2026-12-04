import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { tournamentsApi, type Tournament } from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import { VARIANT_LABELS, featured, formatCountdown, formatWhen } from '@/tournaments/format';
import { useNow } from '@/tournaments/useNow';

// Annonce du tournoi en cours ou du prochain (#345), sur l'accueil et la page
// Jouer. Chargée après le rendu : rien n'apparaît dans la page pré-rendue.

export function TournamentBanner({ style }: { style?: React.CSSProperties }) {
  const token = useAuthStore(s => s.token);
  const [list, setList] = useState<Tournament[] | null>(null);
  const now = useNow();

  useEffect(() => {
    let active = true;
    tournamentsApi.list(token).then(({ ok, data }) => { if (active && ok) setList(data.open); });
    return () => { active = false; };
  }, [token]);

  if (!list) return null;
  // Phase recalculée à l'heure du navigateur : le bandeau bascule tout seul au début.
  const live = list.map(t => (t.phase === 'upcoming' && Date.parse(t.startsAt) <= now && Date.parse(t.endsAt) > now
    ? { ...t, phase: 'running' as const } : t));
  const t = featured(live, now);
  if (!t) return null;

  const running = t.phase === 'running';
  return (
    <aside className="tournament-banner" style={style} aria-label="Tournoi en ligne">
      <div className="tournament-banner__icon" aria-hidden>🏆</div>
      <div className="tournament-banner__text">
        <b>{running ? 'Tournoi en cours' : 'Prochain tournoi'} : {t.title}</b>
        <span>
          {VARIANT_LABELS[t.variant]} · {running
            ? `encore ${formatCountdown(Date.parse(t.endsAt) - now)}`
            : `${formatWhen(t.startsAt)} · dans ${formatCountdown(Date.parse(t.startsAt) - now)}`}
          {t.registered ? ' · vous êtes inscrit' : ''}
        </span>
      </div>
      <Link to={`/tournois/${t.id}`} className={`btn btn--sm ${running ? 'btn--gold' : 'btn--ghost'}`}>
        {running ? 'Jouer' : t.registered ? 'Voir' : 'S’inscrire'}
      </Link>
    </aside>
  );
}
