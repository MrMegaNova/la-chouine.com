import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { tournamentsApi, type Standing, type Tournament, type TournamentPoints } from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import { useNow } from '@/tournaments/useNow';
import { PHASE_LABELS, VARIANT_LABELS, formatCountdown, formatWhen } from '@/tournaments/format';

// Page publique des tournois (#345), pré-rendue : le texte de présentation est
// statique, la liste est chargée après le rendu.

const DEFAULT_POINTS: TournamentPoints = { win: 2, loss: 0, chouine: 1 };
const MEDALS = ['🥇', '🥈', '🥉'];

export function PointsRule({ points = DEFAULT_POINTS }: { points?: TournamentPoints }) {
  return (
    <p style={{ lineHeight: 1.6, color: 'var(--cream-2)', margin: 0 }}>
      Barème : <b>{points.win} points</b> par victoire, {points.loss} par défaite,
      et <b>+{points.chouine}</b> pour une chouine réalisée pendant la partie.
      À égalité, le joueur avec le plus de victoires passe devant, puis celui qui a joué le moins de parties.
    </p>
  );
}

export default function Tournaments() {
  const token = useAuthStore(s => s.token);
  const [data, setData] = useState<{ open: Tournament[]; past: Array<Tournament & { podium: Standing[] }>; points: TournamentPoints } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = useNow();

  useEffect(() => {
    let active = true;
    tournamentsApi.list(token).then(({ ok, data: body }) => {
      if (!active) return;
      if (ok) { setData(body); setError(null); } else setError(body.error ?? 'Chargement impossible.');
    });
    return () => { active = false; };
  }, [token]);

  return (
    <div className="wrap" style={{ maxWidth: 820, paddingTop: 40, paddingBottom: 60 }}>
      <h1 className="section-title">Tournois en ligne</h1>
      <p className="section-sub">
        Retrouvez les autres joueurs à jour et heure fixes, et enchaînez les parties pour grimper au classement du tournoi.
      </p>

      <div className="panel" style={{ marginBottom: 20 }}>
        <h2 style={{ fontFamily: 'var(--serif)', fontSize: 22, marginTop: 0, marginBottom: 8 }}>Comment ça marche&nbsp;?</h2>
        <ul style={{ lineHeight: 1.7, color: 'var(--cream-2)', paddingLeft: 18, margin: '0 0 10px' }}>
          <li>Inscrivez-vous à l’avance, ou rejoignez le tournoi pendant qu’il se déroule.</li>
          <li>Pendant le tournoi, cliquez sur «&nbsp;Jouer&nbsp;» : vous affrontez le prochain inscrit disponible, puis enchaînez avec «&nbsp;Partie suivante&nbsp;».</li>
          <li>Les parties se jouent en 3 points, comptent pour votre classement Elo, et rapportent des points de tournoi.</li>
          <li>À la fin du temps, les parties en cours se terminent et comptent. Le vainqueur reçoit le badge «&nbsp;Vainqueur de tournoi&nbsp;».</li>
        </ul>
        <PointsRule points={data?.points} />
      </div>

      {error && <p className="form-error" role="alert">{error}</p>}
      {!data && !error && <p>Chargement des tournois…</p>}

      {data && (
        <>
          <h2 style={{ fontFamily: 'var(--serif)', fontSize: 24, margin: '26px 0 12px' }}>À venir et en cours</h2>
          {data.open.length === 0 ? (
            <div className="list-empty">Aucun tournoi programmé pour l’instant. Revenez bientôt&nbsp;!</div>
          ) : (
            <div className="list">
              {data.open.map(t => {
                const running = t.phase === 'running' || (t.phase === 'upcoming' && Date.parse(t.startsAt) <= now);
                return (
                  <div key={t.id} className="list-row">
                    <div className="list-row__avatar" aria-hidden>{running ? '🔥' : '🏆'}</div>
                    <div className="list-row__meta">
                      <b className="list-row__name">{t.title}</b>
                      <span className="list-row__sub">
                        {running ? PHASE_LABELS.running : PHASE_LABELS[t.phase]} · {VARIANT_LABELS[t.variant]} · {formatWhen(t.startsAt)} · {t.durationMin} min
                        {' '}· {t.players} inscrit{t.players > 1 ? 's' : ''}
                        {t.phase === 'upcoming' && !running && ` · dans ${formatCountdown(Date.parse(t.startsAt) - now)}`}
                        {t.registered && ' · vous êtes inscrit'}
                      </span>
                    </div>
                    <div className="list-row__actions">
                      <Link to={`/tournois/${t.id}`} className={`btn btn--sm ${running ? 'btn--gold' : 'btn--ghost'}`}>
                        {running ? 'Jouer' : 'Voir'}
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Palmarès : seulement les tournois où au moins une partie a été jouée. */}
          {data.past.some(t => t.podium.length > 0) && (
            <>
              <h2 style={{ fontFamily: 'var(--serif)', fontSize: 24, margin: '30px 0 12px' }}>Palmarès</h2>
              <div className="list">
                {data.past.filter(t => t.podium.length > 0).map(t => (
                  <div key={t.id} className="list-row">
                    <div className="list-row__avatar" aria-hidden>🏁</div>
                    <div className="list-row__meta">
                      <b className="list-row__name">{t.title}</b>
                      <span className="list-row__sub">
                        {formatWhen(t.startsAt)} · {VARIANT_LABELS[t.variant]}
                        {` · ${t.podium.map(p => `${MEDALS[p.rank - 1]} ${p.username} (${p.points} pts)`).join('  ')}`}
                      </span>
                    </div>
                    <div className="list-row__actions">
                      <Link to={`/tournois/${t.id}`} className="btn btn--sm btn--ghost">Classement</Link>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
