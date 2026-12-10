import { create } from 'zustand';
import { useAuthStore } from '@/store/authStore';
import { useNotificationStore } from '@/store/notificationStore';
import { useGameStore } from '@/store/gameStore';
import { onlineApi } from '@/api/client';
import type { Card, GameState, HandResult, Variant, Suit, TrickEntry } from '@/game/types';

// ─── Store PvP en ligne ───────────────────────────────────────────────────────
// Client WebSocket du matchmaking + de la partie. Reçoit du serveur des
// snapshots *filtrés* (notre main visible, l'adverse en décompte) qu'il mappe
// vers la forme `GameState` attendue par GameTable. Les coups sont envoyés au
// serveur (autoritatif) ; aucun moteur ne tourne ici.

// Code de fermeture du serveur quand le compte est supprimé (#238).
const WS_CLOSE_ACCOUNT_DELETED = 4003;
// Jeton révoqué par un changement de mot de passe (#232).
const WS_CLOSE_TOKEN_REVOKED = 4004;

export type OnlineStatus = 'idle' | 'searching' | 'found' | 'playing' | 'over' | 'error';

interface SnapshotPlayer {
  seat: number;
  id?: string | null; // id public du joueur du siège (#85) — profil cliquable
  handCount: number;
  annonce: number;
  wonCount: number;
  hand?: Card[];
  won?: Card[]; // sa propre pile uniquement (#74)
}
interface ServerSnapshot {
  sessionId: string;
  you: number;
  variant: Variant;
  target: 3 | 5;
  rated?: boolean;
  tournamentId?: string | null; // partie de tournoi (#345)
  names: string[];
  scores: number[];
  trump: Suit | null;
  turnUp: Card | null;
  talonCount: number;
  trick: TrickEntry[];
  leader: number;
  turn: number;
  phase: 'cut' | 'cutReveal' | 'draw' | 'final';
  handOver: boolean;
  handNo: number;
  // Coupe (#201) : cartes révélées par siège (le paquet caché n'est jamais
  // transmis) + échéance. En phase `cut`, `deadline` est l'échéance de forfait ;
  // en `cutReveal`, toutes les cartes sont révélées, `reveal` est vrai et
  // `dealer` désigne le donneur (pour afficher « qui commence »). null hors coupe.
  cut: {
    picks: (Card | null)[];
    deadline: number | null;
    deckCount?: number; // cartes restant à choisir (#216) — paquet jamais transmis
    reveal?: boolean;
    dealer?: number;
  } | null;
  lastTrick: { cards: TrickEntry[]; winner: number } | null;
  opponentLastTrick: { cards: TrickEntry[]; winner: number } | null; // (#95)
  clock: TurnClockView | null; // horloge de coup (#141), null hors partie classée
  lastExchange: { seat: number; handNo: number } | null; // échange du 7 d'atout (#76)
  lastAnnounce: { seat: number; sig: string; label: string; cards: Card[] } | null;
  lastHandResult: HandResult | null;
  finished: boolean;
  matchResult: {
    winnerSeat: number | null; // null : match annulé (#228)
    scores: number[];
    forfeit?: { by: number; reason: 'abandon' | 'timeout' };
    cancelled?: { reason: 'cut-timeout' };
  } | null;
  players: SnapshotPlayer[];
}

// Chat en partie (#360) : messages filtrés et transmis par le serveur.
export interface ChatMessage {
  id: string;
  mine: boolean;
  text: string;
  at: number;
}

export interface ForfeitInfo {
  by: number;                      // siège de l'abandonnant
  reason: 'abandon' | 'timeout';
  youWin: boolean;
}

export interface Presence {
  online: number;
  inQueue: number;
  inGame: number;
}

// Vue d'horloge de coup (#141) poussée par le serveur ; le client décompte
// localement entre deux snapshots (le serveur reste la référence).
export interface TurnClockView {
  seat: number | null;       // siège dont l'horloge tourne
  remainingMs: number | null; // temps restant au moment du snapshot
  paused: boolean;            // gelée (un joueur déconnecté)
  baseMs: number;
  reserveMs: number[];        // réserve restante par siège
  timeouts: number[];         // coups automatiques subis par siège
}

// Adversaire trouvé pendant une partie contre l'ordinateur (#367) : la partie
// ne démarre qu'une fois confirmée par le joueur occupé (`confirm`).
export interface MatchProposal {
  id: string;
  opponent: string;
  variant: Variant;
  rated: boolean;
  deadline: number;
  confirm: boolean;   // à nous de confirmer (sinon : on attend l'adversaire)
  accepted: boolean;  // confirmation envoyée
}

// Défi entre amis (#45/#47)
export interface IncomingChallenge {
  challengeId: string;
  from: string;
  variant: Variant;
  rated: boolean;
  expiresAt: number;
}
export interface OutgoingChallenge {
  challengeId: string | null; // null tant que le serveur n'a pas accusé réception
  to: string;
  variant: Variant;
  rated: boolean;
  expiresAt: number | null;
}

interface OnlineState {
  status: OnlineStatus;
  variant: Variant;
  opponent: string | null;
  searchStartedAt: number | null;
  error: string | null;
  game: GameState | null;
  pendingResult: HandResult | null;
  toast: string | null;
  // Abandon / reconnexion (#30)
  opponentDisconnected: boolean;
  opponentDeadline: number | null; // échéance (ms epoch) avant forfait adverse
  reconnecting: boolean;           // notre propre connexion est en cours de reprise
  forfeit: ForfeitInfo | null;     // issue du match si terminé par forfait
  cancelled: boolean;              // match annulé sans vainqueur ni Elo (#228)
  // Présence (#43)
  presence: Presence | null;       // compteurs poussés par le serveur
  // Défis entre amis (#45/#47)
  incomingChallenge: IncomingChallenge | null;
  outgoingChallenge: OutgoingChallenge | null;
  gameRated: boolean | null;       // type de la partie en cours (true = classée)
  clock: TurnClockView | null;     // horloge de coup (#141)
  cutDeadline: number | null;      // échéance de la coupe (#201), ms epoch
  // Tournoi (#345) : file du tournoi, partie de tournoi, et « partie suivante »
  // qui reprend la file du tournoi. `tournamentOver` : la file a été fermée.
  tournamentId: string | null;
  tournamentOver: boolean;
  // Chat en partie (#360)
  chat: ChatMessage[];
  chatUnread: number;              // messages adverses reçus panneau fermé
  chatOpen: boolean;
  chatNotice: string | null;       // dernier refus du serveur (filtre, anti-flood…)
  // Partie contre l'ordinateur pendant la recherche (#367)
  away: boolean;                   // dernier état « occupé » signalé au serveur
  proposal: MatchProposal | null;

  connectPresence: (token: string) => void;
  disconnectPresence: () => void;
  forgetSession: () => void;
  challengeFriend: (friendId: string, friendName: string, variant: Variant, rated: boolean, token: string) => void;
  cancelChallenge: () => void;
  acceptChallenge: () => void;
  declineChallenge: () => void;
  findOpponent: (variant: Variant, token: string) => void;
  findTournamentGame: (tournamentId: string, token: string) => void;
  cancelSearch: () => void;
  setAway: (away: boolean) => void;
  acceptProposal: () => void;
  declineProposal: () => void;
  drawCutCard: (seat: number, index: number) => void;
  playCard: (seat: number, card: Card) => void;
  declareCombo: (seat: number, sig: string, card?: Card) => void;
  exchangeSeven: (seat: number) => void;
  nextHand: () => void;
  rematch: (token: string) => void;
  forfeitGame: () => void;
  leave: () => void;
  sendChat: (text: string) => void;
  setChatOpen: (open: boolean) => void;
}

let ws: WebSocket | null = null;
let lastToken: string | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;
const RECONNECT_DELAY_MS = 2000;
const RECONNECT_MAX = 14; // ~28 s d'essais, sous le délai de grâce serveur (60 s)

// Maintien du pli résolu (#97) : le serveur résout un pli complet
// immédiatement (le snapshot arrive avec `trick: []` et `lastTrick` posé) —
// sans temporisation côté client, la dernière carte ne serait jamais vue.
// Pendant le maintien, le pli complet reste affiché et le snapshot réel est
// mis en attente (seul le plus récent compte, l'état serveur est complet).
const TRICK_HOLD_MS = 2000;
let trickHoldTimer: ReturnType<typeof setTimeout> | null = null;
let heldSnapshot: unknown | null = null;

function clearTrickHold() {
  if (trickHoldTimer) { clearTimeout(trickHoldTimer); trickHoldTimer = null; }
  heldSnapshot = null;
}

function wsUrl(ticket: string): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  // #120 : ticket éphémère, jamais le JWT (qui fuiterait dans les logs proxys).
  return `${proto}://${location.host}/ws?ticket=${encodeURIComponent(ticket)}`;
}

const placeholder = (): Card => ({ s: 'pique', r: '7' });

// Mappe un snapshot serveur vers la forme GameState consommée par GameTable.
// Les cartes des adversaires / talon ne sont que des emplacements (seul le
// décompte est connu ; GameTable n'utilise que leur longueur).
function mapSnapshot(s: ServerSnapshot): GameState {
  const n = s.players.length as 2 | 3 | 4;
  return {
    mode: 'online',
    variant: s.variant,
    playerCount: n,
    diff: 'normal',
    target: s.target,
    names: s.names,
    // En PvP à 2, l'id du joueur distant rend son nom cliquable (#85). À 3-4,
    // null (la table n'expose qu'un seul « adversaire » conceptuel).
    oppId: n === 2 ? (s.players[1 - s.you]?.id ?? null) : null,
    opts: { mode: 'online', variant: s.variant, playerCount: n, target: s.target, names: s.names },
    scores: s.scores,
    dealer: -1,
    handNo: s.handNo,
    lastHandDrawn: false,
    recorded: false,
    viewPlayer: s.you,
    gatePending: false,
    players: s.players.map((p, i) => ({
      hand: i === s.you ? (p.hand ?? []) : Array.from({ length: p.handCount }, placeholder),
      // Sa propre pile est réelle (consultation + brisques exactes, #74) ;
      // l'adverse reste un décompte d'emplacements.
      won: i === s.you ? (p.won ?? []) : Array.from({ length: p.wonCount }, placeholder),
      declared: new Set<string>(),
      annonce: p.annonce,
    })),
    trump: s.trump,
    turnUp: s.turnUp,
    talon: Array.from({ length: Math.max(0, s.talonCount - (s.turnUp ? 1 : 0)) }, placeholder),
    trick: s.trick,
    leader: s.leader,
    turn: s.turn,
    phase: s.phase,
    handOver: s.handOver,
    lastTrickWinner: s.lastTrick ? s.lastTrick.winner : null,
    lastTrick: s.lastTrick,
    // Seul le dernier pli adverse est public (#95) ; le sien est dans `won`.
    lastTrickBySeat: Array.from({ length: n }, (_, i) =>
      i !== s.you && s.opponentLastTrick ? { cards: s.opponentLastTrick.cards, seq: 1 } : null
    ),
    lastAnnounce: s.lastAnnounce ?? null,
    sevenAnnounced: false,
    // Coupe (#201) : seules les cartes révélées sont connues du client ; le
    // paquet caché reste côté serveur (déterminisme, #116).
    cut: {
      deck: [],
      picks: s.cut ? s.cut.picks : Array.from({ length: n }, () => null),
      deckCount: s.cut?.deckCount ?? 0,
    },
  };
}

// Chat en partie (#360)
export const CHAT_MAX = 200;
const CHAT_KEEP = 100;
const NO_CHAT = { chat: [] as ChatMessage[], chatUnread: 0, chatOpen: false, chatNotice: null };
const NO_PROPOSAL = { away: false, proposal: null };

function send(obj: unknown) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

function closeSocket() {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  reconnectAttempts = 0;
  if (ws) {
    try { ws.onclose = null; ws.close(); } catch { /* ignore */ }
    ws = null;
  }
}

export const useOnlineStore = create<OnlineState>((set, get) => {
  // Déduplication du toast d'échange du 7 (#76) : l'état est repoussé à chaque
  // action, on ne notifie qu'au premier snapshot portant un nouvel échange.
  let lastExchangeKey: string | null = null;
  // Indication « qui commence » (#201) : émise une seule fois à l'entrée en
  // phase de révélation (le snapshot `cutReveal` peut être repoussé plusieurs
  // fois — heartbeat, reconnexion).
  let revealAnnounced = false;

  // Applique un snapshot serveur à l'état du store (état autoritaire).
  function applySnapshot(snap: ServerSnapshot) {
    const game = mapSnapshot(snap);
    let pendingResult: HandResult | null = null;
    if (snap.handOver && snap.lastHandResult) pendingResult = snap.lastHandResult;
    const mr = snap.matchResult;
    const forfeit: ForfeitInfo | null = snap.finished && mr?.forfeit
      ? { by: mr.forfeit.by, reason: mr.forfeit.reason, youWin: mr.winnerSeat === snap.you }
      : null;

    // Échange du 7 d'atout (#76) : toast pour les deux joueurs (« Vous » pour
    // l'auteur, son nom pour l'adversaire).
    let exchangeToast: string | null = null;
    const ex = snap.lastExchange;
    if (ex) {
      const key = `${ex.handNo}|${ex.seat}`;
      if (key !== lastExchangeKey) {
        lastExchangeKey = key;
        exchangeToast = ex.seat === snap.you
          ? 'Vous échangez le 7 d’atout'
          : `${snap.names[ex.seat] ?? 'L’adversaire'} échange le 7 d’atout`;
      }
    }
    // Indication « qui commence » (#201) : à l'entrée en phase de révélation, on
    // affiche via le même canal toast que les annonces qui ouvre la partie
    // (donneur = plus petite carte ; le joueur à sa gauche commence).
    let revealToast: string | null = null;
    if (snap.phase === 'cutReveal' && snap.cut?.reveal && !revealAnnounced) {
      revealAnnounced = true;
      const dealer = snap.cut.dealer ?? 0;
      const leader = (dealer + 1) % snap.names.length;
      revealToast = `${snap.names[leader] ?? 'L’adversaire'} commence`;
    }
    if (snap.phase !== 'cutReveal') revealAnnounced = false;

    set({
      game,
      pendingResult,
      forfeit,
      cancelled: snap.finished && !!mr?.cancelled,
      gameRated: snap.rated ?? get().gameRated,
      // Reprise d'une partie de tournoi après rechargement (#345).
      tournamentId: snap.tournamentId !== undefined ? snap.tournamentId : get().tournamentId,
      clock: snap.finished ? null : (snap.clock ?? null), // horloge de coup (#141)
      cutDeadline: snap.finished ? null : (snap.cut?.deadline ?? null), // coupe (#201)
      status: snap.finished ? 'over' : 'playing',
      opponent: snap.names[1 - snap.you] ?? get().opponent,
      ...(exchangeToast ? { toast: exchangeToast } : {}),
      ...(revealToast ? { toast: revealToast } : {}),
      // Un match clos (forfait compris) efface l'alerte de déconnexion adverse.
      ...(snap.finished ? { opponentDisconnected: false, opponentDeadline: null } : {}),
    });
  }

  function handleMessage(raw: string) {
    let msg: { t: string; [k: string]: unknown };
    try { msg = JSON.parse(raw); } catch { return; }

    switch (msg.t) {
      case 'hello':
        // Reconnexion alors que la partie s'est terminée pendant notre absence
        // (forfait déjà prononcé côté serveur) : inutile d'attendre un état.
        if (msg.inSession === false && get().status === 'playing') {
          set({
            status: 'error',
            error: 'La partie s’est terminée pendant votre déconnexion (forfait).',
            opponentDisconnected: false, opponentDeadline: null,
          });
        }
        break;
      case 'queue':
        if (msg.status === 'searching') {
          // Remis en file après une proposition sans suite (#367) : l'ancienneté
          // est gardée, la recherche continue.
          const prev = get().proposal;
          if (msg.requeued && prev) {
            useNotificationStore.getState().showToast(`${prev.opponent} n’a pas confirmé : la recherche continue.`);
          }
          set({
            status: 'searching', ...(msg.variant ? { variant: msg.variant as Variant } : {}),
            ...(msg.requeued ? { proposal: null } : {}),
          });
        } else if (msg.status === 'left' && get().status === 'searching') {
          // Proposition sans réponse (#367) : le serveur a arrêté la recherche.
          if (msg.reason === 'expired') {
            useNotificationStore.getState().showToast('Sans réponse de votre part, la recherche d’adversaire est arrêtée.');
          }
          set({ status: 'idle', searchStartedAt: null, opponent: null, ...NO_PROPOSAL });
        } else if (msg.status === 'closed' && get().status === 'searching') {
          // Tournoi terminé ou indisponible (#345) : la file est fermée.
          set({
            status: 'error', tournamentOver: true, searchStartedAt: null,
            error: (msg.error as string) ?? 'Le tournoi est terminé. Merci d’avoir participé !',
          });
        }
        break;
      case 'matchProposal':
        set({
          proposal: {
            id: String(msg.proposalId),
            opponent: (msg.opponent as string) ?? 'Un joueur',
            variant: (msg.variant as Variant) ?? get().variant,
            rated: msg.rated !== false,
            deadline: Number(msg.deadline) || Date.now() + 30000,
            confirm: msg.confirm === true,
            accepted: msg.confirm !== true,
          },
        });
        break;
      case 'matchFound':
        clearTrickHold();
        // La partie en ligne remplace la partie contre l'ordinateur jouée en
        // attendant (#367) : abandonnée, elle n'est pas enregistrée.
        if (get().away && useGameStore.getState().game) useGameStore.getState().quitGame();
        lastExchangeKey = null; // nouvelle partie : repart la déduplication d'échange (#76)
        set({
          status: 'found',
          opponent: (msg.opponent as string) ?? null,
          gameRated: typeof msg.rated === 'boolean' ? msg.rated : null,
          tournamentId: (msg.tournamentId as string) ?? null,
          incomingChallenge: null,
          outgoingChallenge: null,
          ...NO_CHAT,
          ...NO_PROPOSAL,
        });
        break;
      case 'challenge': {
        // Cycle de vie d'un défi SORTANT (le défi entrant arrive en notification).
        const out = get().outgoingChallenge;
        if (msg.status === 'sent') {
          if (out) set({ outgoingChallenge: { ...out, challengeId: (msg.challengeId as string) ?? null, expiresAt: (msg.expiresAt as number) ?? null } });
        } else if (msg.status === 'declined' || msg.status === 'expired' || msg.status === 'cancelled') {
          const why = msg.status === 'declined' ? 'a refusé le défi' : 'n’a pas répondu au défi';
          if (out) useNotificationStore.getState().showToast(`${out.to} ${why}.`);
          set({ outgoingChallenge: null });
        }
        break;
      }
      case 'presence':
        set({
          presence: {
            online: (msg.online as number) ?? 0,
            inQueue: (msg.inQueue as number) ?? 0,
            inGame: (msg.inGame as number) ?? 0,
          },
        });
        break;
      case 'state': {
        const snap = msg.state as ServerSnapshot;
        // Hors partie (connexion de présence) : un état *terminé* est un écho
        // de fin de match après leave() → à ignorer. Un état *en cours* est une
        // reprise (partie retrouvée après rechargement de la page) → on rentre.
        if (get().status === 'idle' && snap.finished) break;

        // Maintien du pli (#97) : déjà en cours → on ne garde que le dernier
        // snapshot, appliqué à la fin du maintien.
        if (trickHoldTimer) { heldSnapshot = snap; break; }

        // Un pli vient d'être résolu (nous affichions un pli partiel, le
        // serveur renvoie un pli vide avec ses cartes dans `lastTrick`) :
        // montrer le pli complet ~2 s avant d'appliquer l'état réel. Le pli
        // complet (length === playerCount) bloque déjà toute entrée côté UI.
        const cur = get().game;
        if (cur && cur.trick.length > 0 && snap.trick.length === 0 && snap.lastTrick
            && snap.lastTrick.cards.length > cur.trick.length && snap.handNo === cur.handNo) {
          set({ game: { ...cur, trick: snap.lastTrick.cards } });
          trickHoldTimer = setTimeout(() => {
            trickHoldTimer = null;
            const next = (heldSnapshot as ServerSnapshot | null) ?? snap;
            heldSnapshot = null;
            applySnapshot(next);
          }, TRICK_HOLD_MS);
          break;
        }

        applySnapshot(snap);
        break;
      }
      case 'notification':
        // Reçues sur le socket de présence (#43) ; routage par `kind` (#44).
        if (msg.kind === 'friendRequest') {
          useNotificationStore.getState().onFriendRequest((msg.from as string) ?? 'Un joueur');
        } else if (msg.kind === 'challenge') {
          set({
            incomingChallenge: {
              challengeId: msg.challengeId as string,
              from: (msg.from as string) ?? 'Un ami',
              variant: (msg.variant as Variant) ?? 'classic',
              rated: msg.rated === true,
              expiresAt: (msg.expiresAt as number) ?? Date.now() + 60000,
            },
          });
        } else if (msg.kind === 'sanction') {
          // Décision de modération (#360) : le profil relu affiche la notification.
          useAuthStore.getState().refreshUser();
        } else if (msg.kind === 'challengeCancelled') {
          const inc = get().incomingChallenge;
          if (inc && inc.challengeId === msg.challengeId) {
            useNotificationStore.getState().showToast(`Le défi de ${inc.from} a été annulé.`);
            set({ incomingChallenge: null });
          }
        }
        break;
      case 'chat': {
        const m: ChatMessage = {
          id: String(msg.id), mine: msg.mine === true, text: String(msg.text ?? ''), at: Number(msg.at) || Date.now(),
        };
        if (get().chat.some(c => c.id === m.id)) break;
        set(st => ({
          chat: [...st.chat, m].slice(-CHAT_KEEP),
          chatUnread: !m.mine && !st.chatOpen ? st.chatUnread + 1 : st.chatUnread,
          chatNotice: m.mine ? null : st.chatNotice,
        }));
        break;
      }
      case 'chatHistory': {
        // Reprise après reconnexion : l'historique du serveur fait foi.
        const list = Array.isArray(msg.messages) ? (msg.messages as ChatMessage[]) : [];
        set({ chat: list.slice(-CHAT_KEEP) });
        break;
      }
      case 'chatRefused':
        set({ chatNotice: (msg.error as string) ?? 'Message refusé.' });
        break;
      case 'opponentDisconnected':
        set({ opponentDisconnected: true, opponentDeadline: (msg.deadline as number) ?? null });
        break;
      case 'opponentReconnected':
        set({ opponentDisconnected: false, opponentDeadline: null });
        break;
      case 'error': {
        const err = (msg.error as string) ?? 'Erreur réseau.';
        if (get().status === 'idle') {
          // Hors partie (ex. défi impossible) : toast global, et on referme
          // l'attente d'un défi sortant jamais accusé par le serveur.
          useNotificationStore.getState().showToast(err);
          if (get().outgoingChallenge?.challengeId === null) set({ outgoingChallenge: null });
        } else {
          set({ toast: err });
        }
        break;
      }
    }
  }

  // Reprise de NOTRE connexion : le serveur accorde un délai de grâce avant
  // forfait ; on retente donc en boucle (le serveur repousse l'état complet à
  // la reconnexion). Au-delà de RECONNECT_MAX, on abandonne et on l'affiche.
  function tryReconnect() {
    if (!lastToken || reconnectAttempts >= RECONNECT_MAX) {
      set({ reconnecting: false, status: 'error', error: 'Connexion perdue.' });
      return;
    }
    reconnectAttempts++;
    set({ reconnecting: true });
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      ensureSocket(lastToken!, () => {
        reconnectAttempts = 0;
        set({ reconnecting: false });
      });
    }, RECONNECT_DELAY_MS);
  }

  // Connexion de présence : reprise silencieuse, sans urgence.
  function scheduleIdleReconnect() {
    if (!lastToken) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (get().status === 'idle' && lastToken) ensureSocket(lastToken, () => {});
    }, 30000);
  }

  function searchLostWhileAway() {
    useNotificationStore.getState().showToast('Connexion perdue : la recherche d’adversaire est arrêtée.');
    set({ status: 'idle', searchStartedAt: null, opponent: null, away: false, proposal: null });
  }

  function ensureSocket(token: string, onOpen: () => void) {
    lastToken = token;
    if (ws && ws.readyState === WebSocket.OPEN) { onOpen(); return; }
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (ws) { try { ws.onclose = null; ws.close(); } catch { /* ignore */ } }
    // #120 : on demande d'abord un ticket éphémère (authentifié), puis on ouvre
    // le WS avec ?ticket= — le JWT ne transite jamais dans l'URL.
    const openWith = (ticket: string) => {
      ws = new WebSocket(wsUrl(ticket));
      ws.onopen = onOpen;
      ws.onmessage = (e) => handleMessage(typeof e.data === 'string' ? e.data : '');
      // onclose est l'unique point de décision (onerror est toujours suivi de onclose).
      ws.onclose = (e) => {
        ws = null;
        set({ presence: null }); // chiffres périmés dès qu'on est déconnecté
        // Compte supprimé (#238), éventuellement depuis un autre onglet : pas de
        // reconnexion, la session n'existe plus.
        if (e.code === WS_CLOSE_ACCOUNT_DELETED) {
          get().forgetSession();
          useAuthStore.getState().logout();
          return;
        }
        // Mot de passe changé (#232). Depuis cet appareil, le nouveau jeton est
        // déjà enregistré : reconnexion immédiate, la partie reprend. Sinon, la
        // session de cet appareil n'est plus valide.
        if (e.code === WS_CLOSE_TOKEN_REVOKED) {
          // `token` : jeton d'ouverture de CE socket. `lastToken` ne convient pas :
          // App rappelle connectPresence dès que le jeton change.
          const current = useAuthStore.getState().token;
          if (current && current !== token) {
            ensureSocket(current, () => {});
          } else {
            get().forgetSession();
            useAuthStore.getState().logout();
          }
          return;
        }
        const st = get().status;
        if (st === 'playing' || st === 'found') {
          tryReconnect(); // partie en cours : le délai de grâce nous couvre
        } else if (st === 'searching' && get().away) {
          // Partie contre l'ordinateur en cours (#367) : on ne la masque pas ;
          // le serveur a retiré le joueur de la file.
          searchLostWhileAway();
          scheduleIdleReconnect();
        } else if (st === 'searching') {
          set({ status: 'error', error: 'Connexion perdue.' });
        } else {
          scheduleIdleReconnect();
        }
      };
    };

    onlineApi.wsTicket(token).then((res) => {
      if (res.ok && res.data?.ticket) { openWith(res.data.ticket); return; }
      // Échec d'émission du ticket : traité comme une perte de connexion.
      const st = get().status;
      if (st === 'playing' || st === 'found') tryReconnect();
      else if (st === 'searching' && get().away) searchLostWhileAway();
      else if (st === 'searching') set({ status: 'error', error: 'Connexion perdue.' });
    });
  }

  return {
    status: 'idle',
    variant: 'classic',
    tournamentId: null,
    tournamentOver: false,
    ...NO_CHAT,
    ...NO_PROPOSAL,
    opponent: null,
    searchStartedAt: null,
    error: null,
    game: null,
    pendingResult: null,
    toast: null,
    opponentDisconnected: false,
    opponentDeadline: null,
    reconnecting: false,
    forfeit: null, cancelled: false,
    presence: null,
    incomingChallenge: null,
    outgoingChallenge: null,
    gameRated: null,
    clock: null,
    cutDeadline: null,

    // Présence : socket ouvert dès la connexion de l'utilisateur (#43). Sert
    // aussi de canal de reprise si une partie était en cours (le serveur
    // repousse l'état à la connexion).
    connectPresence: (token) => {
      ensureSocket(token, () => {});
    },

    // ── Défis entre amis (#45/#47) ──
    challengeFriend: (friendId, friendName, variant, rated, token) => {
      if (get().outgoingChallenge || get().status !== 'idle') return;
      set({ outgoingChallenge: { challengeId: null, to: friendName, variant, rated, expiresAt: null } });
      ensureSocket(token, () => send({ t: 'challenge', action: 'invite', to: friendId, variant, rated }));
    },

    cancelChallenge: () => {
      const out = get().outgoingChallenge;
      if (out?.challengeId) send({ t: 'challenge', action: 'cancel', challengeId: out.challengeId });
      set({ outgoingChallenge: null });
    },

    acceptChallenge: () => {
      const inc = get().incomingChallenge;
      if (!inc) return;
      send({ t: 'challenge', action: 'accept', challengeId: inc.challengeId });
      set({ incomingChallenge: null }); // matchFound suivra ; sinon une erreur (toast)
    },

    declineChallenge: () => {
      const inc = get().incomingChallenge;
      if (!inc) return;
      send({ t: 'challenge', action: 'decline', challengeId: inc.challengeId });
      set({ incomingChallenge: null });
    },

    // À la déconnexion de l'utilisateur — ne touche jamais à une partie en cours.
    disconnectPresence: () => {
      if (get().status !== 'idle') return;
      lastToken = null;
      closeSocket();
      set({ presence: null });
    },

    // Compte supprimé (#238) : contrairement à disconnectPresence, ferme le socket
    // et remet tout à zéro quel que soit l'état, la partie étant déjà perdue.
    forgetSession: () => {
      lastToken = null;
      closeSocket();
      clearTrickHold();
      set({
        status: 'idle', game: null, pendingResult: null, opponent: null,
        searchStartedAt: null, error: null, gameRated: null, clock: null, cutDeadline: null,
        opponentDisconnected: false, opponentDeadline: null, reconnecting: false, forfeit: null, cancelled: false,
        presence: null, incomingChallenge: null, outgoingChallenge: null, tournamentId: null, tournamentOver: false, ...NO_CHAT,
        ...NO_PROPOSAL,
      });
    },

    findOpponent: (variant, token) => {
      clearTrickHold();
      set({
        status: 'searching', variant, opponent: null, error: null, game: null,
        pendingResult: null, searchStartedAt: Date.now(), tournamentId: null, tournamentOver: false, ...NO_PROPOSAL,
        opponentDisconnected: false, opponentDeadline: null, reconnecting: false, forfeit: null, cancelled: false,
      });
      ensureSocket(token, () => send({ t: 'queue', action: 'join', variant }));
    },

    // File d'un tournoi en cours (#345) : la variante est celle du tournoi.
    findTournamentGame: (tournamentId, token) => {
      clearTrickHold();
      set({
        status: 'searching', opponent: null, error: null, game: null,
        pendingResult: null, searchStartedAt: Date.now(), tournamentId, tournamentOver: false, ...NO_PROPOSAL,
        opponentDisconnected: false, opponentDeadline: null, reconnecting: false, forfeit: null, cancelled: false,
      });
      ensureSocket(token, () => send({ t: 'queue', action: 'join', tournamentId }));
    },

    // NB : depuis #43, annuler/quitter ne ferme plus le socket — il reste la
    // connexion de présence (et le canal de reprise) tant qu'on est connecté.
    cancelSearch: () => {
      send({ t: 'queue', action: 'leave' });
      set({ status: 'idle', searchStartedAt: null, opponent: null, ...NO_PROPOSAL });
    },

    // Partie contre l'ordinateur pendant la recherche (#367) : le serveur doit
    // demander confirmation avant de nous lancer dans une partie en ligne.
    setAway: (away) => {
      if (get().status !== 'searching' || get().tournamentId || get().away === away) return;
      send({ t: 'queue', action: 'away', away });
      set({ away });
    },

    acceptProposal: () => {
      const p = get().proposal;
      if (!p || p.accepted) return;
      send({ t: 'queue', action: 'accept', proposalId: p.id });
      set({ proposal: { ...p, accepted: true } }); // matchFound suivra
    },

    declineProposal: () => {
      if (!get().proposal) return;
      send({ t: 'queue', action: 'decline' });
      set({ status: 'idle', searchStartedAt: null, opponent: null, ...NO_PROPOSAL });
    },

    // Coupe (#201) : on signale qu'on pioche, le serveur détermine la carte (#116).
    // L'index = carte choisie parmi les 32 face cachée (#216) ; le serveur
    // résout la carte (le client ne connaît jamais le paquet).
    drawCutCard: (_seat, index) => send({ t: 'action', action: { type: 'cut', index } }),
    playCard: (_seat, card) => send({ t: 'action', action: { type: 'play', card: { s: card.s, r: card.r } } }),
    // L'annonce accompagne une carte de la combinaison (#77) — action atomique.
    declareCombo: (_seat, sig, card) => send({
      t: 'action',
      action: { type: 'declare', sig, card: card ? { s: card.s, r: card.r } : undefined },
    }),
    exchangeSeven: () => send({ t: 'action', action: { type: 'exchangeSeven' } }),
    nextHand: () => send({ t: 'action', action: { type: 'nextHand' } }),

    rematch: (token) => {
      // Tournoi (#345) : « partie suivante » dans la file du tournoi.
      const tournamentId = get().tournamentId;
      if (tournamentId) { get().findTournamentGame(tournamentId, token); return; }
      const variant = get().variant;
      clearTrickHold();
      set({
        status: 'searching', opponent: null, game: null, pendingResult: null, error: null,
        searchStartedAt: Date.now(), ...NO_PROPOSAL,
        opponentDisconnected: false, opponentDeadline: null, reconnecting: false, forfeit: null, cancelled: false,
      });
      ensureSocket(token, () => send({ t: 'queue', action: 'join', variant }));
    },

    // Abandon volontaire : le serveur clôt le match (victoire adverse) et
    // renverra l'état final ; l'appelant décide ensuite de quitter ou non.
    forfeitGame: () => send({ t: 'action', action: { type: 'forfeit' } }),

    // Chat (#360) : le serveur filtre, puis renvoie le message aux deux joueurs.
    sendChat: (text) => {
      const t = text.trim();
      if (!t) return;
      set({ chatNotice: null });
      send({ t: 'chat', text: t.slice(0, CHAT_MAX) });
    },
    setChatOpen: (open) => set(open ? { chatOpen: true, chatUnread: 0 } : { chatOpen: false }),

    leave: () => {
      send({ t: 'queue', action: 'leave' });
      clearTrickHold();
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      reconnectAttempts = 0;
      set({
        status: 'idle', game: null, pendingResult: null, opponent: null,
        searchStartedAt: null, error: null, gameRated: null, clock: null, cutDeadline: null,
        opponentDisconnected: false, opponentDeadline: null, reconnecting: false, forfeit: null, cancelled: false,
        tournamentId: null, tournamentOver: false, ...NO_CHAT, ...NO_PROPOSAL,
      });
      // Le socket reste ouvert (présence) ; s'il était tombé, on le relance.
      if (lastToken) ensureSocket(lastToken, () => {});
    },
  };
});
