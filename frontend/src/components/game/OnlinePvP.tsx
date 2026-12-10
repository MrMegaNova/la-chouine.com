import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '@/store/authStore';
import { reportsApi } from '@/api/client';
import { useOnlineStore, type MatchProposal } from '@/store/onlineStore';
import { useGameStore } from '@/store/gameStore';
import { DEFAULT_AI_SETTINGS, useGameLauncher } from '@/hooks/useGameLauncher';
import { MatchProposalAlert } from './MatchProposal';
import { useSecondsLeft } from '@/hooks/useSecondsLeft';
import { GameTable, type GameController } from './GameTable';
import { playSound } from '@/sound/sounds';
import { InviteFriend } from '@/components/InviteFriend';
import { useNotificationStore } from '@/store/notificationStore';

// Délai de recherche sans adversaire au-delà duquel on propose d'inviter
// quelqu'un (#354) ou de jouer contre l'ordinateur en attendant (#367).
export const INVITE_AFTER_S = 9;

// Pilote l'expérience PvP en ligne, rendue en overlay plein écran :
//   - recherche d'adversaire (file d'attente) → écran d'attente,
//   - match trouvé → bref écran de transition,
//   - partie en cours → GameTable alimentée par le serveur (via contrôleur),
//     avec bannières de déconnexion (la nôtre ou celle de l'adversaire) et
//     écran de fin si le match se conclut par forfait (#30).
export function OnlinePvP() {
  const navigate = useNavigate();
  const { token } = useAuthStore();
  const o = useOnlineStore();
  const { startAI } = useGameLauncher();
  // Partie contre l'ordinateur jouée en attendant un adversaire (#367).
  const playingAI = useGameStore(s => !!s.game);
  const { status, setAway } = o;

  // Le serveur sait si l'on est occupé : un adversaire trouvé devra alors être
  // confirmé. Revenu sur l'écran de recherche, l'appariement redevient immédiat.
  useEffect(() => {
    if (status === 'searching') setAway(playingAI);
  }, [status, playingAI, setAway]);

  // Fin par forfait (#155) : fanfare ou trombone, une seule fois par match.
  const forfeitResult = o.status === 'over' && o.forfeit ? (o.forfeit.youWin ? 'win' : 'lose') : null;
  useEffect(() => {
    if (forfeitResult) playSound(forfeitResult);
  }, [forfeitResult]);

  if (o.status === 'idle') return null;

  const proposalAlert = o.status === 'searching' && o.proposal?.confirm ? (
    <MatchProposalAlert
      proposal={o.proposal}
      playingAI={playingAI}
      onAccept={o.acceptProposal}
      onDecline={() => {
        o.declineProposal();
        if (playingAI) useNotificationStore.getState().showToast('Recherche arrêtée : bonne fin de partie !');
      }}
    />
  ) : null;

  // La recherche continue en arrière-plan de la partie contre l'ordinateur.
  if (o.status === 'searching' && playingAI) return proposalAlert;

  if (o.status === 'searching' || o.status === 'found' || o.status === 'error') {
    return (
      <>
      <Waiting
        status={o.status}
        opponent={o.opponent}
        error={o.error}
        rated={o.gameRated}
        tournament={!!o.tournamentId}
        tournamentOver={o.tournamentOver}
        startedAt={o.searchStartedAt}
        canInvite={!o.tournamentId}
        proposal={o.proposal}
        onPlayAI={o.tournamentId ? undefined : () => startAI({ ...DEFAULT_AI_SETTINGS, variant: o.variant })}
        onCancel={() => o.cancelSearch()}
        onHome={() => { o.leave(); navigate('/'); }}
        onStandings={o.tournamentId ? () => { const id = o.tournamentId; o.leave(); navigate(`/tournois/${id}`); } : null}
      />
      {proposalAlert}
      </>
    );
  }

  // status 'playing' | 'over' : la partie (ou son résultat) est affichée par GameTable.
  if (!o.game) return null;

  const goHome = () => { o.leave(); navigate('/'); };
  // Tournoi (#345) : « partie suivante » reprend la file du tournoi.
  const rematchLabel = o.tournamentId ? 'Partie suivante' : undefined;

  const controller: GameController = {
    game: o.game,
    pendingResult: o.pendingResult,
    toast: o.toast,
    playCard: o.playCard,
    declareCombo: o.declareCombo,
    exchangeSeven: o.exchangeSeven,
    drawCutCard: o.drawCutCard,
    cutDeadline: o.cutDeadline,
    revealForPlayer: () => {},
    quitGame: () => {
      // Quitter en pleine partie = abandon : l'adversaire gagne par forfait.
      if (o.status === 'playing') {
        if (!window.confirm('Abandonner la partie ? Votre adversaire gagnera par forfait.')) return;
        o.forfeitGame();
      }
      goHome();
    },
    clearPendingResult: () => {},
    online: {
      nextHand: o.nextHand,
      rematch: () => { if (token) o.rematch(token); },
      home: goHome,
      rematchLabel,
    },
    chat: {
      messages: o.chat,
      unread: o.chatUnread,
      notice: o.chatNotice,
      opponent: o.opponent,
      open: o.chatOpen,
      setOpen: o.setChatOpen,
      send: o.sendChat,
      report: async (reason, comment) => {
        if (!token) return 'Connectez-vous pour signaler.';
        const { ok, data } = await reportsApi.create({ reason, comment }, token);
        return ok ? null : (data.error ?? 'Signalement impossible.');
      },
    },
  };

  return (
    <>
      <GameTable controller={controller} />
      {o.status === 'playing' && o.reconnecting && (
        <Banner text="Connexion perdue — tentative de reconnexion…" />
      )}
      {o.status === 'playing' && !o.reconnecting && o.opponentDisconnected && (
        <OpponentGoneBanner opponent={o.opponent} deadline={o.opponentDeadline} />
      )}
      {o.status === 'over' && o.cancelled && (
        <CancelledEnd
          rematchLabel={rematchLabel}
          onRematch={token ? () => o.rematch(token) : null}
          onHome={goHome}
        />
      )}
      {o.status === 'over' && o.forfeit && (
        <ForfeitEnd
          youWin={o.forfeit.youWin}
          reason={o.forfeit.reason}
          opponent={o.opponent}
          rematchLabel={rematchLabel}
          onRematch={token ? () => o.rematch(token) : null}
          onHome={goHome}
        />
      )}
    </>
  );
}

function Banner({ text }: { text: string }) {
  return (
    <div style={{
      position: 'fixed', top: 14, left: '50%', transform: 'translateX(-50%)', zIndex: 80,
      padding: '10px 18px', borderRadius: 12, border: '1px solid var(--gold)',
      background: '#102a20', color: 'var(--cream)', fontSize: 14, maxWidth: '92vw',
    }}>
      {text}
    </div>
  );
}

// L'adversaire a perdu la connexion : compte à rebours avant sa défaite par
// forfait (il peut revenir à temps, le serveur nous le signalera).
function OpponentGoneBanner({ opponent, deadline }: { opponent: string | null; deadline: number | null }) {
  const [left, setLeft] = useState(() =>
    deadline ? Math.max(0, Math.ceil((deadline - Date.now()) / 1000)) : null);
  useEffect(() => {
    if (!deadline) return;
    const id = setInterval(
      () => setLeft(Math.max(0, Math.ceil((deadline - Date.now()) / 1000))), 500);
    return () => clearInterval(id);
  }, [deadline]);

  const who = opponent ?? 'Votre adversaire';
  return (
    <Banner text={left !== null
      ? `⚠️ ${who} est déconnecté — victoire par forfait dans ${left}s s'il ne revient pas.`
      : `⚠️ ${who} est déconnecté — en attente de son retour…`}
    />
  );
}

// Match annulé (#228) : aucun des deux joueurs n'a coupé à temps.
function CancelledEnd({ onRematch, onHome, rematchLabel = '⚔ Rejouer' }: { onRematch: (() => void) | null; onHome: () => void; rematchLabel?: string }) {
  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 80,
      background: 'rgba(8, 23, 16, .82)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 18,
    }}>
      <div role="dialog" aria-labelledby="cancelled-title" style={{ textAlign: 'center', maxWidth: 380, padding: 32, border: '1px solid var(--gold)', borderRadius: 20, background: '#102a20' }}>
        <h2 id="cancelled-title" style={{ fontFamily: 'var(--serif)', fontSize: 26, margin: '0 0 8px' }}>
          Partie annulée
        </h2>
        <p className="dialog-text" style={{ marginBottom: 20 }}>
          Aucun des deux joueurs n'a coupé à temps. La partie ne compte pas : votre classement Elo ne change pas.
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {onRematch && <button className="btn btn--gold btn--full" onClick={onRematch}>{rematchLabel}</button>}
          <button className="btn btn--ghost btn--full" onClick={onHome}>Retour à l'accueil</button>
        </div>
      </div>
    </div>
  );
}

// Fin de match par forfait (abandon volontaire ou déconnexion prolongée).
function ForfeitEnd({
  youWin, reason, opponent, onRematch, onHome, rematchLabel = '⚔ Rejouer',
}: {
  youWin: boolean;
  reason: 'abandon' | 'timeout';
  opponent: string | null;
  rematchLabel?: string;
  onRematch: (() => void) | null;
  onHome: () => void;
}) {
  const who = opponent ?? 'Votre adversaire';
  const detail = youWin
    ? (reason === 'timeout'
        ? `${who} ne s'est pas reconnecté à temps.`
        : `${who} a abandonné la partie.`)
    : 'Vous avez abandonné la partie.';
  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 80,
      background: 'rgba(8, 23, 16, .82)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 18,
    }}>
      <div style={{ textAlign: 'center', maxWidth: 380, padding: 32, border: '1px solid var(--gold)', borderRadius: 20, background: '#102a20' }}>
        <div style={{ fontSize: 40, marginBottom: 10 }}>{youWin ? '🏆' : '🏳️'}</div>
        <h2 style={{ fontFamily: 'var(--serif)', fontSize: 26, margin: '0 0 8px' }}>
          {youWin ? 'Victoire par forfait !' : 'Défaite par forfait'}
        </h2>
        <p className="dialog-text" style={{ marginBottom: 20 }}>{detail} Votre classement Elo a été mis à jour.</p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {onRematch && <button className="btn btn--gold btn--full" onClick={onRematch}>{rematchLabel}</button>}
          <button className="btn btn--ghost btn--full" onClick={onHome}>Retour à l'accueil</button>
        </div>
      </div>
    </div>
  );
}

export function Waiting({
  status, opponent, error, rated, tournament, tournamentOver, startedAt, canInvite = false, proposal = null, onPlayAI,
  onCancel, onHome, onStandings,
}: {
  status: 'searching' | 'found' | 'error';
  opponent: string | null;
  error: string | null;
  rated: boolean | null;
  tournament: boolean;
  tournamentOver: boolean;
  onStandings: (() => void) | null;
  startedAt: number | null;
  // Proposer le lien d'invitation quand la recherche s'éternise (#354).
  canInvite?: boolean;
  // Adversaire trouvé qui doit encore confirmer (#367).
  proposal?: MatchProposal | null;
  // Jouer contre l'ordinateur pendant que la recherche continue (#367).
  onPlayAI?: () => void;
  onCancel: () => void;
  onHome: () => void;
}) {
  const [elapsed, setElapsed] = useState(() =>
    startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0);
  const waitingFor = proposal && !proposal.confirm ? proposal : null;
  const showHelp = status === 'searching' && elapsed >= INVITE_AFTER_S && !waitingFor;
  const showInvite = canInvite && showHelp;
  const showPlayAI = !!onPlayAI && showHelp;
  const confirmLeft = useSecondsLeft(waitingFor?.deadline ?? null);
  useEffect(() => {
    if (status !== 'searching' || !startedAt) return;
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 500);
    return () => clearInterval(id);
  }, [status, startedAt]);

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 70,
      background: 'radial-gradient(120% 80% at 50% 22%, #1a4233 0%, #0c2018 60%, #081710 100%)',
      display: 'flex', padding: 18, overflowY: 'auto',
    }}>
      {/* margin auto plutôt qu'alignItems: center : centré, mais défilable sans
          couper le haut quand l'encart d'invitation allonge la carte (#354). */}
      <div style={{ margin: 'auto', textAlign: 'center', maxWidth: 380, padding: 32, border: '1px solid var(--gold)', borderRadius: 20, background: '#102a20' }}>
        {status === 'searching' && (
          <>
            <style>{'@keyframes lc-spin{to{transform:rotate(360deg)}}'}</style>
            <div aria-hidden="true" style={{
              width: 44, height: 44, margin: '0 auto 18px', borderRadius: '50%',
              border: '3px solid rgba(201,161,74,.25)', borderTopColor: 'var(--gold)',
              animation: 'lc-spin 0.8s linear infinite',
            }} />
            {waitingFor ? (
              <>
                <h2 style={{ fontFamily: 'var(--serif)', fontSize: 26, margin: '0 0 8px' }}>Adversaire trouvé&nbsp;!</h2>
                <p className="dialog-text" style={{ marginBottom: 20 }} role="status">
                  {waitingFor.opponent} termine une partie contre l’ordinateur. En attente de sa
                  confirmation… {confirmLeft ?? 0}s
                </p>
              </>
            ) : (
              <>
                <h2 style={{ fontFamily: 'var(--serif)', fontSize: 26, margin: '0 0 8px' }}>
                  {tournament ? 'Tournoi : recherche d’un adversaire…' : 'Recherche d\'un adversaire…'}
                </h2>
                <p className="dialog-text" style={{ marginBottom: 20 }}>
                  {tournament
                    ? 'Vous affronterez le prochain inscrit disponible, si possible un autre que votre dernier adversaire.'
                    : 'On vous met en relation avec un joueur de niveau proche.'} {elapsed}s
                </p>
              </>
            )}
            {showPlayAI && (
              <section className="panel" style={{ marginBottom: 16, textAlign: 'left' }} aria-labelledby="play-ai-title">
                <h3 id="play-ai-title" style={{ fontFamily: 'var(--serif)', fontSize: 24, marginBottom: 4 }}>
                  Jouez en attendant
                </h3>
                <p style={{ fontSize: 16, marginBottom: 12 }}>
                  Faites une partie contre l’ordinateur : la recherche continue. Dès qu’un joueur
                  arrive, vous aurez 30&nbsp;s pour le rejoindre.
                </p>
                <button className="btn btn--gold btn--full btn--tap" onClick={onPlayAI}>Jouer contre l’ordinateur</button>
                <p style={{ fontSize: 14, marginTop: 8, opacity: 0.85 }}>Niveau Confirmé, partie non classée.</p>
              </section>
            )}
            {showInvite && (showPlayAI ? (
              <details style={{ textAlign: 'left', marginBottom: 16 }}>
                <summary style={{ cursor: 'pointer', fontWeight: 700, minHeight: 44, display: 'flex', alignItems: 'center' }}>
                  Ou invitez quelqu’un à vous rejoindre
                </summary>
                <InviteFriend
                  title="Inviter quelqu’un"
                  intro="Envoyez-lui ce lien : la recherche continue pendant ce temps."
                />
              </details>
            ) : (
              <InviteFriend
                title="Personne pour le moment ?"
                intro="Invitez quelqu'un à vous rejoindre : la recherche continue pendant ce temps."
                style={{ textAlign: 'left' }}
              />
            ))}
            <button className="btn btn--ghost btn--full" onClick={onCancel}>Annuler</button>
          </>
        )}
        {status === 'found' && (
          <>
            <div style={{ fontSize: 40, marginBottom: 10 }}>{rated === false ? '🤝' : '⚔️'}</div>
            <h2 style={{ fontFamily: 'var(--serif)', fontSize: 26, margin: '0 0 8px' }}>Adversaire trouvé&nbsp;!</h2>
            <p className="dialog-text">
              {opponent ? `Face à ${opponent}` : 'Préparation de la partie…'}
              {tournament ? ' · partie de tournoi' : rated === false ? ' · partie amicale' : rated === true ? ' · partie classée' : ''}
            </p>
          </>
        )}
        {status === 'error' && (
          <>
            <div style={{ fontSize: 40, marginBottom: 10 }}>{tournamentOver ? '🏁' : '⚠️'}</div>
            <h2 style={{ fontFamily: 'var(--serif)', fontSize: 24, margin: '0 0 8px' }}>{tournamentOver ? 'Tournoi terminé' : 'Connexion interrompue'}</h2>
            <p className="dialog-text" style={{ marginBottom: 20 }}>{error ?? 'Une erreur est survenue.'}</p>
            {tournamentOver && onStandings && (
              <button className="btn btn--gold btn--full" style={{ marginBottom: 10 }} onClick={onStandings}>Voir le classement</button>
            )}
            <button className={`btn ${tournamentOver && onStandings ? 'btn--ghost' : 'btn--gold'} btn--full`} onClick={onHome}>Retour à l'accueil</button>
          </>
        )}
      </div>
    </div>
  );
}
