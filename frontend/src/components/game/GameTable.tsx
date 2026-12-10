import { useCallback, useEffect, useRef, useState } from 'react';
import { useGameSounds } from '@/sound/useGameSounds';
import { SoundToggle } from './SoundToggle';
import { useGameStore } from '@/store/gameStore';
import { useAuthStore } from '@/store/authStore';
import { getLegalMoves, getAvailableCombos, isBrisque, comboCards } from '@/game/engine';
import { SUIT_SYMBOL } from '@/game/constants';
import { PlayingCard } from './PlayingCard';
import { HandResult } from './HandResult';
import { TurnTimer } from './TurnTimer';
import { DealerCut } from './DealerCut';
import { RulesPanel } from './RulesPanel';
import { ChatPanel } from './ChatPanel';
import { trackEvent } from '@/analytics/journey';
import type { ChatMessage } from '@/store/onlineStore';
import type { ReportReason } from '@/api/client';
import type { Card, Combo, GameState, HandResult as HandResultType } from '@/game/types';
import styles from './GameTable.module.scss';

// Pilote la table : le store local (jeu IA/local) ou un contrôleur « online »
// (jeu PvP via WebSocket). GameTable n'a pas à savoir lequel.
export interface GameController {
  game: GameState | null;
  pendingResult: HandResultType | null;
  toast: string | null;
  playCard: (seat: number, card: Card) => void;
  declareCombo: (seat: number, sig: string, card?: Card) => void;
  exchangeSeven: (seat: number) => void;
  drawCutCard: (seat: number, index: number) => void;
  revealForPlayer: (seat: number) => void;
  quitGame: () => void;
  clearPendingResult: () => void;
  // Échéance de la coupe (#201) pour le compte à rebours en ligne (sinon null).
  cutDeadline?: number | null;
  // Callbacks de fin de coup/match en mode online (sinon comportement local).
  online?: {
    nextHand: () => void;
    rematch: () => void;
    home: () => void;
    // Libellé du bouton de revanche : « Partie suivante » en tournoi (#345).
    rematchLabel?: string;
  };
  // Chat avec l'adversaire (#360), en ligne seulement.
  chat?: {
    messages: ChatMessage[];
    unread: number;
    notice: string | null;
    opponent: string | null;
    open: boolean;
    setOpen: (open: boolean) => void;
    send: (text: string) => void;
    // Signalement de l'adversaire : message d'erreur, ou null si enregistré.
    report?: (reason: ReportReason, comment: string) => Promise<string | null>;
  };
}

function initials(name: string): string {
  return name.replace(/[^A-Za-zÀ-ÿ0-9]/g, '').slice(0, 2).toUpperCase();
}

export function GameTable({ controller }: { controller?: GameController } = {}) {
  const localStore = useGameStore();
  const ctrl: GameController = controller ?? localStore;
  const { game, pendingResult, toast, playCard, declareCombo, exchangeSeven,
    drawCutCard, revealForPlayer, quitGame, clearPendingResult } = ctrl;
  const { user, token } = useAuthStore();
  useGameSounds(game, pendingResult); // effets sonores (#155)
  const toastRef = useRef<HTMLDivElement>(null);
  // Consultation des plis (#74/#95) : 'mine' = ses propres plis, 'opp' = le
  // dernier pli ramassé par l'adversaire (seul pli adverse que la règle
  // autorise à revoir — même si on a ramassé des plis depuis).
  const [tricksView, setTricksView] = useState<'mine' | 'opp' | null>(null);
  // Aide-mémoire des règles, consultable pendant la partie.
  const [rulesOpen, setRulesOpen] = useState(false);
  const closeRules = useCallback(() => setRulesOpen(false), []);
  // Chat (#360) : un seul panneau latéral à la fois, règles ou chat.
  const chat = ctrl.chat;
  const chatOpen = !!chat?.open;
  const setChatOpen = chat?.setOpen;
  const closeChat = useCallback(() => setChatOpen?.(false), [setChatOpen]);
  const toggleRules = () => {
    if (!rulesOpen) { setChatOpen?.(false); trackEvent('rules_open', { where: 'game' }); }
    setRulesOpen(o => !o);
  };
  const toggleChat = () => {
    if (!chatOpen) setRulesOpen(false);
    setChatOpen?.(!chatOpen);
  };
  // Annonce en attente (#77) : sélectionnée, elle se valide en jouant une
  // carte qui la compose (la règle : annoncer = jouer en même temps).
  const [pendingAnnounce, setPendingAnnounce] = useState<Combo | null>(null);
  // Étalage de la dernière annonce (les cartes montrées à l'adversaire).
  const [reveal, setReveal] = useState<GameState['lastAnnounce']>(null);
  const revealKey = useRef<string | null>(null);

  useEffect(() => {
    if (!toast || !toastRef.current) return;
    toastRef.current.classList.add(styles.toastVisible);
    const t = setTimeout(() => toastRef.current?.classList.remove(styles.toastVisible), 2400);
    return () => clearTimeout(t);
  }, [toast]);

  // Étalage de l'annonce (#77) : à chaque nouvelle annonce (la sienne comme
  // celle de l'adversaire), montre ses cartes quelques secondes. Dédupliqué
  // par main+siège+annonce (l'état online est repoussé à chaque action).
  const announce = game?.lastAnnounce ?? null;
  const announceKey = announce && game ? `${game.handNo}|${announce.seat}|${announce.sig}` : null;
  useEffect(() => {
    if (!announce || !announceKey || revealKey.current === announceKey) return;
    revealKey.current = announceKey;
    setReveal(announce);
    const t = setTimeout(() => setReveal(null), 4500);
    return () => clearTimeout(t);
  }, [announceKey]);

  // L'annonce en attente tombe si ce n'est plus notre entame.
  const turnNow = game?.turn;
  const trickLen = game?.trick.length;
  useEffect(() => { setPendingAnnounce(null); }, [turnNow, trickLen]);

  if (!game) return null;

  // Phase de la coupe (#201) : avant la 1ʳᵉ donne, on affiche le tirage du
  // donneur plutôt que la table. L'humain pioche son slot ; en local, c'est le
  // siège dont c'est le tour de regarder (viewPlayer), sinon le siège 0.
  if (game.phase === 'cut' || game.phase === 'cutReveal') {
    // En pass-and-play local, on fait piocher chaque siège humain à tour de
    // rôle : on cible le premier siège pas encore servi. Sinon, le joueur local
    // pioche son propre siège : `viewPlayer` vaut 0 en IA mais le siège réel du
    // client en PvP (#205) — le coder en dur à 0 empêchait le 2ᵉ joueur de
    // piocher et affichait « (vous) » sur l'adversaire. En révélation
    // (cutReveal), cutSeat est sans effet (plus de slot cliquable).
    const cutSeat = game.mode === 'local'
      ? Math.max(0, game.cut.picks.findIndex(p => p === null))
      : game.viewPlayer;
    return (
      <DealerCut
        game={game}
        me={cutSeat}
        onDraw={(seat, index) => drawCutCard(seat, index)}
        deadline={ctrl.cutDeadline ?? null}
      />
    );
  }

  const me = game.viewPlayer;
  const n = game.playerCount;
  // `trick.length < playerCount` : tant qu'un pli complet n'est pas résolu (le
  // tour reste sur le dernier joueur le temps de l'animation), on ne considère
  // pas que c'est « à nous » de jouer — sinon les cartes restantes restent
  // cliquables et s'empilent dans le pli.
  const trickPending = game.trick.length >= n;
  const myTurn = game.turn === me && !((game.mode === 'ai' || game.mode === 'friend') && me > 0) && !game.handOver && !game.gatePending && !trickPending;
  const legalMoves = myTurn ? getLegalMoves(game, me) : [];
  // Annonces (#90) : possibles à l'entame comme en réponse (« lorsque son
  // adversaire a abattu sa carte, il doit montrer son annonce »). En réponse
  // de phase finale, une annonce n'est proposée que si l'une de ses cartes
  // est un coup légal (annoncer = jouer une carte de l'annonce, #77). La
  // chouine, qui gagne le coup sans jouer, reste réservée à l'entame.
  const combos = myTurn
    ? getAvailableCombos(game, me).filter(c => c.type === 'chouine'
        ? game.trick.length === 0
        : comboCards(game.players[me].hand, c).some(cc => legalMoves.includes(cc)))
    : [];

  // Cartes jouables : pendant une annonce en attente, seules les cartes qui
  // composent l'annonce ET restent légales sont jouables (#77/#90) ; sinon,
  // les coups légaux.
  const announceCards = pendingAnnounce
    ? comboCards(game.players[me].hand, pendingAnnounce).filter(c => legalMoves.includes(c))
    : null;
  const playableCards = announceCards ?? legalMoves;

  const onPlay = (card: Card) => {
    if (!myTurn || !playableCards.includes(card)) return;
    if (pendingAnnounce) {
      declareCombo(me, pendingAnnounce.sig, card); // annonce + carte, d'un même geste
      setPendingAnnounce(null);
      return;
    }
    playCard(me, card);
  };

  return (
    <div className={styles.table}>
      {/* Header */}
      <div className={styles.topBar}>
        <button className="btn btn--ghost btn--sm" onClick={() => quitGame()}>← Quitter</button>
        <SoundToggle />
        <button
          type="button"
          className={`btn btn--ghost btn--sm ${rulesOpen ? styles.rulesOn : ''}`}
          aria-expanded={rulesOpen}
          aria-controls="rules-panel"
          onClick={toggleRules}
        >
          <span aria-hidden="true">📖</span> Règles
        </button>
        {chat && (
          <button
            type="button"
            className={`btn btn--ghost btn--sm ${styles.chatBtn} ${chatOpen ? styles.rulesOn : ''}`}
            aria-expanded={chatOpen}
            aria-controls="chat-panel"
            onClick={toggleChat}
          >
            <span aria-hidden="true">💬</span> Chat
            {chat.unread > 0 && !chatOpen && (<>
              <span className={styles.unread} aria-hidden="true">{chat.unread > 9 ? '9+' : chat.unread}</span>
              {' '}<span className={styles.srOnly}>
                {chat.unread} {chat.unread > 1 ? 'nouveaux messages' : 'nouveau message'}
              </span>
            </>)}
          </button>
        )}
        <div className={styles.scoreRow}>
          {game.names.map((name, i) => {
            // L'encart (nom + score) ouvre le profil dans un NOUVEL onglet (#85) :
            // la table est un overlay hors <Routes>, un lien même-onglet ne ferait
            // que changer l'URL sans quitter la partie. Soi → /profil ; l'adversaire
            // en PvP à 2 (oppId connu) → /joueur/:id ; sinon non cliquable.
            const href = i === me
              ? (user ? '/profil' : null)
              : (n === 2 && game.oppId ? `/joueur/${game.oppId}` : null);
            const cls = `score-pill ${i === me ? styles.scoreMe : ''}`;
            const inner = <><span>{name}</span><b>{game.scores[i]}</b></>;
            return href ? (
              <a
                key={i}
                className={cls}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                title={`Voir le profil de ${name}`}
                style={{ textDecoration: 'none', color: 'inherit', cursor: 'pointer' }}
              >
                {inner}
              </a>
            ) : (
              <div key={i} className={cls}>{inner}</div>
            );
          })}
        </div>
        <TrumpBadge trump={game.trump} variant={game.variant} target={game.target} />
      </div>

      <div className={styles.stage}>
      <div className={styles.stageMain}>
      {/* Horloge de coup (#141) — partie classée en ligne, visible des deux. */}
      <div style={{ display: 'flex', justifyContent: 'center', padding: '2px 0' }}>
        <TurnTimer me={me} names={game.names} />
      </div>

      {/* Felt */}
      <div className={styles.felt}>
        <div ref={toastRef} className={styles.toast}>{toast}</div>

        {/* Opponents */}
        <div className={styles.oppArea}>
          {Array.from({ length: n - 1 }, (_, j) => {
            const opp = (me + j + 1) % n;
            const isActive = game.turn === opp;
            return (
              <div key={opp} className={`${styles.oppSlot} ${isActive ? styles.oppActive : ''}`}>
                <span className={styles.oppName}>
                  {/* En PvP à 2, on connaît l'id du joueur distant (oppId) :
                      son nom ouvre sa page profil dans un nouvel onglet (#85).
                      En IA/local ou à 3-4 joueurs (id par siège inconnu), nom
                      en texte simple. */}
                  {n === 2 && game.oppId ? (
                    <a
                      href={`/joueur/${game.oppId}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`Voir le profil de ${game.names[opp]}`}
                      style={{ color: 'inherit', textDecoration: 'underline dotted' }}
                    >
                      {game.names[opp]}
                    </a>
                  ) : game.names[opp]}
                  {isActive ? ' ▶' : ''}
                </span>
                <div className={styles.oppCards}>
                  {game.players[opp].hand.map((_, i) => (
                    <PlayingCard key={i} back />
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        {/* Mid row */}
        <div className={styles.midRow}>
          {/* Talon */}
          <div className={styles.talonBox}>
            <div className={styles.talonStack}>
              {Array.from({ length: Math.min(3, game.talon.length + (game.turnUp ? 1 : 0)) }, (_, i) => (
                <div key={i} className={styles.talonCard} style={{ top: i * 2, left: i * 1.5 }}>
                  <PlayingCard back />
                </div>
              ))}
              {game.turnUp && (
                <div className={styles.turnup}>
                  <PlayingCard card={game.turnUp} trump />
                </div>
              )}
            </div>
            <span className={styles.talonCount}>
              {game.phase === 'final' ? 'Talon épuisé' : `Talon : ${game.talon.length + (game.turnUp ? 1 : 0)}`}
            </span>
          </div>

          {/* Trick */}
          <div className={styles.trickZone}>
            {game.trick.map((t, i) => (
              // Glisse directionnelle (#97) : ma carte monte depuis ma main,
              // celle d'un adversaire descend depuis son côté de la table.
              <div key={i} className={`${styles.trickSlot} ${t.p === me ? styles.fromMe : styles.fromOpp}`}>
                <span className={styles.trickLabel}>{game.names[t.p]}</span>
                <PlayingCard card={t.card} trump={game.trump !== null && t.card.s === game.trump} />
              </div>
            ))}
          </div>

          {/* Plis à l'écran en permanence : ses propres plis et le dernier
              pli adverse, en mini-cartes (cliquer agrandit). Les brisques
              adverses ne sont pas affichées : la règle ne donne droit qu'au
              dernier pli adverse (#74), à chacun de retenir les cartes tombées. */}
          <TricksCorner game={game} me={me} onOpen={setTricksView} />
        </div>

        {/* Action bar */}
        <div className={styles.actBar}>
          {game.handOver ? (
            <span className="note">Coup terminé.</span>
          ) : game.gatePending ? null : myTurn ? (
            pendingAnnounce ? (
              <>
                <span className="note" style={{ alignSelf: 'center' }}>
                  {pendingAnnounce.label} — jouez maintenant une des cartes surlignées pour valider l'annonce.
                </span>
                <button className="btn btn--ghost btn--sm" onClick={() => setPendingAnnounce(null)}>
                  Annuler l'annonce
                </button>
              </>
            ) : (
            <>
              {combos.map(c => (
                <button
                  key={c.sig}
                  className={`btn ${c.type === 'chouine' ? 'btn--wine' : 'btn--gold'} btn--sm`}
                  onClick={() => c.type === 'chouine' ? declareCombo(me, c.sig) : setPendingAnnounce(c)}
                >
                  {c.type === 'chouine' ? '⚑ ' : c.setsTrump ? '♦ ' : `+${c.value} `}
                  {c.label}
                  {c.setsTrump ? ' (fixe atout)' : ''}
                </button>
              ))}
              {/* L'échange du 7 est permis aussi en réponse (#76) : la règle
                  n'exige que la présence de la retourne, pas d'avoir la main. */}
              {game.turnUp && game.phase === 'draw' && game.trump &&
                game.players[me].hand.some(c => c.s === game.trump && c.r === '7') && (
                  <button className="btn btn--ghost btn--sm" onClick={() => exchangeSeven(me)}>
                    Échanger le 7 d'atout
                  </button>
                )}
              <span className="note" style={{ alignSelf: 'center' }}>
                {game.trick.length === 0
                  ? (combos.length > 0
                      ? 'Pour annoncer : cliquez sur l\'annonce, puis jouez une de ses cartes — ou entamez directement.'
                      : 'À vous d\'entamer.')
                  : combos.length > 0
                    ? 'Pour annoncer : cliquez sur l\'annonce, puis jouez une de ses cartes — ou répondez directement.'
                    : `À vous de répondre${game.phase === 'final' ? ' (fournir / monter / couper)' : ''}.`}
              </span>
            </>
            )
          ) : (game.mode === 'ai' || game.mode === 'friend') && game.turn > 0 ? (
            <span className="note" style={{ alignSelf: 'center' }}>
              🤖 {game.names[game.turn]} réfléchit…
            </span>
          ) : (
            <span className="note" style={{ alignSelf: 'center' }}>
              En attente de {game.names[game.turn]}…
            </span>
          )}
        </div>

        {/* My hand */}
        <div className={styles.myHand}>
          {game.gatePending ? (
            game.players[me].hand.map((_, i) => <PlayingCard key={i} back />)
          ) : (
            game.players[me].hand.map((card, i) => {
              const playable = myTurn && playableCards.includes(card);
              return (
                <PlayingCard
                  key={i}
                  card={card}
                  trump={game.trump !== null && card.s === game.trump}
                  playable={playable}
                  dim={myTurn && !playable}
                  onClick={() => onPlay(card)}
                  style={{ ['--deal-delay' as string]: `${i * 50}ms` }}
                />
              );
            })
          )}
        </div>
      </div>
      </div>

      {rulesOpen && (
        <RulesPanel
          variant={game.variant}
          playerCount={n}
          target={game.target}
          online={!!ctrl.online}
          onClose={closeRules}
        />
      )}
      {chat && chatOpen && (
        <ChatPanel
          messages={chat.messages}
          notice={chat.notice}
          opponent={chat.opponent}
          onSend={chat.send}
          onClose={closeChat}
          onReport={chat.report}
        />
      )}
      </div>

      {/* Gate screen */}
      {game.gatePending && (
        <div className={styles.gate}>
          <div className={styles.gateContent}>
            <div className="list-row__avatar" style={{ width: 64, height: 64, fontSize: 26, display: 'grid', placeItems: 'center' }}>
              {initials(game.names[game.turn])}
            </div>
            <h2 style={{ fontFamily: 'var(--serif)', fontSize: 28, margin: '14px 0 8px' }}>
              Au tour de {game.names[game.turn]}
            </h2>
            <p className="dialog-text" style={{ marginBottom: 18 }}>Passez l'appareil, puis révélez le jeu.</p>
            <button className="btn btn--gold btn--full" onClick={() => revealForPlayer(game.turn)}>
              Voir mon jeu
            </button>
          </div>
        </div>
      )}

      {/* Étalage de la dernière annonce (#77) : les cartes sont montrées,
          comme la règle l'exige (« étalées sur le tapis »). */}
      {reveal && (
        <div style={{
          position: 'fixed', top: 70, left: '50%', transform: 'translateX(-50%)', zIndex: 55,
          padding: '12px 18px', borderRadius: 14, border: '1px solid var(--gold)',
          background: '#102a20', textAlign: 'center', maxWidth: '92vw',
        }}>
          <div className="note" style={{ marginBottom: 8 }}>
            {game.names[reveal.seat]} annonce <b>{reveal.label}</b>
          </div>
          <div style={{ display: 'flex', gap: 6, justifyContent: 'center' }}>
            {reveal.cards.map((c, i) => (
              <PlayingCard key={i} card={c} size={52} trump={game.trump !== null && c.s === game.trump} />
            ))}
          </div>
        </div>
      )}

      {/* Consultation des plis (#74) */}
      {tricksView && (
        <TricksPanel game={game} me={me} view={tricksView} onClose={() => setTricksView(null)} />
      )}

      {/* End of hand result */}
      {pendingResult && (
        <HandResult
          result={pendingResult}
          game={game}
          onNext={clearPendingResult}
          token={token}
          userId={user?.id ?? null}
          online={ctrl.online}
        />
      )}
    </div>
  );
}

// Dernier pli ramassé par un adversaire (#95) — le plus récent si plusieurs.
function opponentLastTrick(game: GameState, me: number) {
  let best: { cards: GameState['trick']; seq: number; p: number } | null = null;
  for (let p = 0; p < game.lastTrickBySeat.length; p++) {
    const t = game.lastTrickBySeat[p];
    if (p !== me && t && (best === null || t.seq > best.seq)) {
      best = { cards: t.cards, seq: t.seq, p };
    }
  }
  return best;
}

// Les cartes sont empochées pli après pli, dans l'ordre : on les regroupe par
// tranches de N pour retrouver chaque pli (#95).
function splitTricks(won: Card[], n: number): Card[][] {
  return Array.from({ length: Math.floor(won.length / n) }, (_, k) => won.slice(k * n, k * n + n));
}

// Encart permanent des plis : tous ses plis et le dernier pli adverse restent
// visibles dans un coin du tapis, sans avoir à les demander (retour joueur de
// Lavardin). Chaque bloc ouvre le panneau agrandi (#74/#95).
function TricksCorner({ game, me, onOpen }: {
  game: GameState; me: number; onOpen: (view: 'mine' | 'opp') => void;
}) {
  const n = game.playerCount;
  const won = game.players[me].won;
  const myTricks = splitTricks(won, n);
  const briq = won.filter(isBrisque).length;
  const oppLast = opponentLastTrick(game, me);
  const isTrump = (c: Card) => game.trump !== null && c.s === game.trump;
  return (
    <div className={styles.captureInfo}>
      {/* Plis et annonces des adversaires : un simple compte. */}
      {game.names.map((name, p) => {
        if (p === me) return null;
        const pl = game.players[p];
        return (
          <span key={p} className={styles.captLine}>
            {name} — plis {Math.floor(pl.won.length / n)}{pl.annonce ? ` · ann ${pl.annonce}` : ''}
          </span>
        );
      })}

      <button type="button" className={styles.tricksBlock} disabled={!oppLast}
        aria-label="Pli adverse" title="Agrandir le dernier pli adverse"
        onClick={() => onOpen('opp')}>
        <span className={styles.tricksTitle}>
          {oppLast ? `Dernier pli de ${game.names[oppLast.p]}` : 'Pli adverse : aucun'}
        </span>
        {oppLast && (
          <span className={styles.miniTrick} data-testid="opp-last-trick">
            {oppLast.cards.map((t, i) => <PlayingCard key={i} card={t.card} trump={isTrump(t.card)} />)}
          </span>
        )}
      </button>

      <button type="button" className={`${styles.tricksBlock} ${styles.captMe}`} disabled={myTricks.length === 0}
        aria-label="Mes plis" title="Agrandir mes plis"
        onClick={() => onOpen('mine')}>
        <span className={styles.tricksTitle}>
          Mes plis : {myTricks.length} · brisque{briq > 1 ? 's' : ''} {briq}
          {game.players[me].annonce ? ` · ann ${game.players[me].annonce}` : ''}
        </span>
        {myTricks.length > 0 && (
          <span className={styles.miniTricks} data-testid="my-tricks">
            {myTricks.map((cards, k) => (
              <span key={k} className={styles.miniTrick}>
                {cards.map((c, i) => <PlayingCard key={i} card={c} trump={isTrump(c)} />)}
              </span>
            ))}
          </span>
        )}
      </button>
    </div>
  );
}

// Panneau de consultation (#74/#95) : ses propres plis à volonté (groupés pli
// par pli), ou le dernier pli ramassé par l'adversaire — conformément à la
// règle de Lavardin.
function TricksPanel({ game, me, view, onClose }: {
  game: GameState; me: number; view: 'mine' | 'opp'; onClose: () => void;
}) {
  const mine = view === 'mine';
  const n = game.playerCount;
  const won = game.players[me].won;
  const myTricks = mine ? splitTricks(won, n) : [];
  const briq = mine ? won.filter(isBrisque).length : 0;
  const oppLast = mine ? null : opponentLastTrick(game, me);
  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(8,23,16,.75)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 18,
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          maxWidth: 520, maxHeight: '80vh', overflowY: 'auto', padding: 22,
          border: '1px solid var(--gold)', borderRadius: 18, background: '#102a20', textAlign: 'center',
        }}
      >
        <h3 style={{ fontFamily: 'var(--serif)', fontSize: 22, margin: '0 0 4px' }}>
          {mine ? 'Mes plis' : 'Pli adverse'}
        </h3>
        <p className="note" style={{ marginBottom: 14 }}>
          {mine
            ? `${myTricks.length} pli${myTricks.length > 1 ? 's' : ''} · ${briq} brisque${briq > 1 ? 's' : ''}`
            : oppLast ? `Dernier pli ramassé par ${game.names[oppLast.p]}` : 'Aucun pli adverse pour l\'instant.'}
        </p>
        {mine ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {myTricks.map((cards, k) => (
              <div key={k} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'center' }}>
                <span className="note" style={{ minWidth: 38, textAlign: 'right' }}>Pli {k + 1}</span>
                {cards.map((c, i) => (
                  <PlayingCard key={i} card={c} size={64} trump={game.trump !== null && c.s === game.trump} />
                ))}
              </div>
            ))}
          </div>
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'center' }}>
            {(oppLast?.cards ?? []).map((t, i) => (
              <div key={i} style={{ textAlign: 'center' }}>
                <div className="note" style={{ marginBottom: 3 }}>{game.names[t.p]}</div>
                <PlayingCard card={t.card} size={64} trump={game.trump !== null && t.card.s === game.trump} />
              </div>
            ))}
          </div>
        )}
        <button className="btn btn--ghost btn--full" style={{ marginTop: 18 }} onClick={onClose}>Fermer</button>
      </div>
    </div>
  );
}

function TrumpBadge({ trump, variant, target }: { trump: string | null; variant: string; target: number }) {
  if (!trump) {
    if (variant === 'mondoubleau') {
      return <span className="score-pill" style={{ opacity: 0.85 }}>Sans atout</span>;
    }
    return null;
  }
  const sym = SUIT_SYMBOL[trump as keyof typeof SUIT_SYMBOL];
  const isRed = trump === 'coeur' || trump === 'carreau';
  return (
    <span className="score-pill">
      Atout <b style={{ color: isRed ? 'var(--wine-2)' : 'var(--cream)' }}>{sym}</b> · {target} pts
    </span>
  );
}
