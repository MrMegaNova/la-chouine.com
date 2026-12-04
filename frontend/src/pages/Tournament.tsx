import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { tournamentsApi, type Standing, type Tournament as TournamentData, type TournamentPoints } from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import { useOnlineStore } from '@/store/onlineStore';
import { useNow } from '@/tournaments/useNow';
import { PointsRule } from './Tournaments';
import { PHASE_LABELS, VARIANT_LABELS, formatCountdown, formatWhen } from '@/tournaments/format';

// Page d'un tournoi (#345) : compte à rebours, inscription, bouton « Jouer »
// pendant le tournoi, classement rafraîchi en direct.

type Detail = TournamentData & { standings: Standing[] };

// Rafraîchissement du classement : fréquent pendant le tournoi.
const REFRESH_MS = { upcoming: 60_000, running: 10_000, closing: 10_000 } as const;

export default function Tournament() {
  const { id = '' } = useParams();
  const { token, user } = useAuthStore();
  const findTournamentGame = useOnlineStore(s => s.findTournamentGame);
  const [t, setT] = useState<Detail | null>(null);
  const [points, setPoints] = useState<TournamentPoints | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const now = useNow();

  const load = useCallback(async () => {
    const { ok, status, data } = await tournamentsApi.get(id, token);
    if (ok) { setT(data.tournament); setPoints(data.points); setError(null); }
    else setError(status === 404 ? 'Ce tournoi n’existe pas.' : data.error ?? 'Chargement impossible.');
  }, [id, token]);

  useEffect(() => { load(); }, [load]);

  const phase = t?.phase;
  useEffect(() => {
    if (phase !== 'upcoming' && phase !== 'running' && phase !== 'closing') return;
    const timer = setInterval(load, REFRESH_MS[phase]);
    return () => clearInterval(timer);
  }, [phase, load]);

  // Début ou fin atteint à l'heure du navigateur : on recharge pour basculer.
  const startsAt = t ? Date.parse(t.startsAt) : 0;
  const endsAt = t ? Date.parse(t.endsAt) : 0;
  const boundaryPassed = !!t && ((t.phase === 'upcoming' && now >= startsAt) || (t.phase === 'running' && now >= endsAt));
  useEffect(() => { if (boundaryPassed) load(); }, [boundaryPassed, load]);

  if (error) {
    return (
      <div className="wrap" style={{ maxWidth: 820, paddingTop: 40, paddingBottom: 60 }}>
        <p className="form-error" role="alert">{error}</p>
        <Link to="/tournois" style={{ color: 'var(--gold-soft)' }}>Voir tous les tournois</Link>
      </div>
    );
  }
  if (!t) return <div className="wrap" style={{ paddingTop: 40 }}><p>Chargement…</p></div>;

  const act = async (fn: () => Promise<{ ok: boolean; data: { error?: string } }>) => {
    setBusy(true); setActionError(null);
    const { ok, data } = await fn();
    setBusy(false);
    if (!ok) setActionError(data.error ?? 'Action impossible.');
    await load();
  };

  const me = user ? t.standings.find(s => s.userId === user.id) : undefined;
  const running = t.phase === 'running';
  const open = t.phase === 'upcoming' || running;

  return (
    <div className="wrap" style={{ maxWidth: 820, paddingTop: 40, paddingBottom: 60 }}>
      <p style={{ margin: '0 0 6px' }}><Link to="/tournois" style={{ color: 'var(--gold-soft)' }}>← Tous les tournois</Link></p>
      <h1 className="section-title">{t.title}</h1>
      <p className="section-sub">
        {PHASE_LABELS[t.phase]} · {VARIANT_LABELS[t.variant]} · {formatWhen(t.startsAt)} · {t.durationMin} min
        {t.weekly && ' · chaque semaine'}
      </p>

      <div className="panel tournament-status" style={{ marginBottom: 20 }}>
        <div className="tournament-status__clock" aria-live="polite">
          {t.phase === 'upcoming' && <>Début dans <b>{formatCountdown(startsAt - now)}</b></>}
          {running && <>Fin dans <b>{formatCountdown(endsAt - now)}</b></>}
          {t.phase === 'closing' && <>Temps écoulé : les dernières parties se terminent.</>}
          {t.phase === 'finished' && <>Tournoi terminé.</>}
          {t.phase === 'cancelled' && <>Ce tournoi a été annulé.</>}
        </div>
        <div className="tournament-status__actions">
          {open && !token && (
            <Link to="/connexion" className="btn btn--gold">Se connecter pour participer</Link>
          )}
          {open && token && running && (
            <button className="btn btn--gold" disabled={busy} onClick={() => findTournamentGame(t.id, token)}>
              ⚔ Jouer
            </button>
          )}
          {open && token && !running && !t.registered && (
            <button className="btn btn--gold" disabled={busy} onClick={() => act(() => tournamentsApi.register(t.id, token))}>
              S’inscrire
            </button>
          )}
          {open && token && !running && t.registered && (
            <>
              <span className="note">✓ Vous êtes inscrit</span>
              <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => act(() => tournamentsApi.unregister(t.id, token))}>
                Se désinscrire
              </button>
            </>
          )}
        </div>
        {actionError && <p className="form-error" role="alert">{actionError}</p>}
        {open && token && !running && t.registered && (
          <p className="note" style={{ margin: '8px 0 0' }}>
            {user?.tournamentEmails === false
              ? <>Les rappels par email sont désactivés dans votre <Link to="/profil" style={{ color: 'var(--gold-soft)' }}>profil</Link>.</>
              : <>Vous recevrez un rappel par email une heure avant le début (désactivable dans votre <Link to="/profil" style={{ color: 'var(--gold-soft)' }}>profil</Link>).</>}
          </p>
        )}
        {running && me && (
          <p className="note" style={{ margin: '8px 0 0' }}>
            Votre tournoi : {me.rank === 1 ? '1ᵉʳ' : `${me.rank}ᵉ`} · {me.points} pts · {me.games} partie{me.games > 1 ? 's' : ''}
          </p>
        )}
      </div>

      <div className="panel" style={{ marginBottom: 20 }}>
        <PointsRule points={points} />
      </div>

      <h2 style={{ fontFamily: 'var(--serif)', fontSize: 24, margin: '26px 0 12px' }}>
        {t.phase === 'upcoming' ? `Inscrits (${t.standings.length})` : 'Classement'}
        {running && <span className="note"> · mis à jour en direct</span>}
      </h2>
      {t.standings.length === 0 ? (
        <div className="list-empty">Aucun inscrit pour l’instant.</div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="admin-table tournament-standings">
            <thead>
              <tr><th>#</th><th>Joueur</th><th>Points</th><th>Parties</th><th className="wide-only">Victoires</th><th className="wide-only">Chouines</th></tr>
            </thead>
            <tbody>
              {t.standings.map(s => (
                <tr key={s.userId} className={s.userId === user?.id ? 'is-me' : undefined}>
                  {/* Pas de rang sans partie jouée : un inscrit absent n'est pas « 1ᵉʳ ». */}
                  <td>{s.games === 0 ? '—' : s.rank <= 3 && t.phase === 'finished' ? ['🥇', '🥈', '🥉'][s.rank - 1] : s.rank}</td>
                  <td><Link to={`/joueur/${s.userId}`} style={{ color: 'var(--cream)' }}>{s.username}</Link></td>
                  <td><b>{s.points}</b></td>
                  <td>{s.games}</td>
                  <td className="wide-only">{s.wins}</td>
                  <td className="wide-only">{s.chouines}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
