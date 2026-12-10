// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/api/client', () => ({
  authApi: {},
  usersApi: {},
  friendsApi: { requests: vi.fn() },
  onlineApi: { wsTicket: vi.fn() },
}));

import { onlineApi } from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import { useOnlineStore } from '@/store/onlineStore';
import { useGameStore } from '@/store/gameStore';
import { useNotificationStore } from '@/store/notificationStore';

const mocked = <T,>(fn: T) => fn as unknown as ReturnType<typeof vi.fn>;

class FakeWebSocket {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  close = vi.fn();
  send = vi.fn();
  constructor(public url: string) { FakeWebSocket.instances.push(this); }
}

async function openSocket() {
  useOnlineStore.getState().connectPresence('tok');
  await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
  return FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('WebSocket', FakeWebSocket);
  FakeWebSocket.instances = [];
  mocked(onlineApi.wsTicket).mockReset();
  mocked(onlineApi.wsTicket).mockResolvedValue({ ok: true, status: 200, data: { ticket: 'tick' } });
  useAuthStore.setState({ token: 'tok', user: null });
  useOnlineStore.setState({ status: 'idle', error: null, game: null });
});

afterEach(() => {
  useOnlineStore.getState().forgetSession();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('onlineStore : jeton révoqué (#232)', () => {
  it('fermeture 4004 après un changement de mot de passe ici : reconnexion avec le nouveau jeton', async () => {
    const ws = await openSocket();
    useOnlineStore.setState({ status: 'playing' });
    // Profile enregistre le nouveau jeton, App rappelle connectPresence.
    useAuthStore.setState({ token: 'tok2' });
    useOnlineStore.getState().connectPresence('tok2');

    ws.onclose?.({ code: 4004 });
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBe(2));
    expect(mocked(onlineApi.wsTicket)).toHaveBeenLastCalledWith('tok2');
    expect(useAuthStore.getState().token).toBe('tok2');
    expect(useOnlineStore.getState().status).toBe('playing');
  });

  it('fermeture 4004 sans nouveau jeton : déconnexion, sans reconnexion', async () => {
    const ws = await openSocket();
    useOnlineStore.setState({ status: 'playing' });

    ws.onclose?.({ code: 4004 });
    expect(useAuthStore.getState().token).toBeNull();
    expect(useOnlineStore.getState().status).toBe('idle');

    const calls = mocked(onlineApi.wsTicket).mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocked(onlineApi.wsTicket).mock.calls.length).toBe(calls);
  });
});

describe('onlineStore : compte supprimé (#238)', () => {
  it('fermeture 4003 : déconnexion, sans aucune reconnexion, même en pleine partie', async () => {
    const ws = await openSocket();
    useOnlineStore.setState({ status: 'playing' });

    ws.onclose?.({ code: 4003 });
    expect(useAuthStore.getState().token).toBeNull();
    expect(useOnlineStore.getState().status).toBe('idle');
    expect(useOnlineStore.getState().reconnecting).toBe(false);

    const calls = mocked(onlineApi.wsTicket).mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocked(onlineApi.wsTicket).mock.calls.length).toBe(calls);
  });

  it('une autre fermeture en partie relance bien la reprise', async () => {
    const ws = await openSocket();
    useOnlineStore.setState({ status: 'playing' });

    ws.onclose?.({ code: 1006 });
    expect(useAuthStore.getState().token).toBe('tok');
    expect(useOnlineStore.getState().reconnecting).toBe(true);
  });

  it('forgetSession ferme le socket quel que soit l’état', async () => {
    const ws = await openSocket();
    useOnlineStore.setState({ status: 'over' });

    useOnlineStore.getState().forgetSession();
    expect(ws.close).toHaveBeenCalled();
    expect(ws.onclose).toBeNull();
    expect(useOnlineStore.getState().status).toBe('idle');
  });
});

// Instantané produit par le GameSession du serveur après une coupe sans pioche.
const CANCELLED_SNAPSHOT = {"sessionId":"t","you":0,"variant":"classic","target":3,"rated":true,"names":["Alice","Bob"],"scores":[0,0],"trump":null,"turnUp":null,"talonCount":0,"trick":[],"leader":0,"turn":0,"phase":"cut","handOver":false,"handNo":0,"cut":{"picks":[null,null],"deadline":null,"deckCount":32},"lastTrick":null,"opponentLastTrick":null,"clock":{"seat":null,"remainingMs":null,"paused":false,"baseMs":20000,"reserveMs":[120000,120000],"timeouts":[0,0]},"lastExchange":null,"lastAnnounce":null,"lastHandResult":null,"finished":true,"matchResult":{"winnerSeat":null,"scores":[0,0],"cancelled":{"reason":"cut-timeout"}},"players":[{"seat":0,"id":"u1","handCount":0,"annonce":0,"wonCount":0,"hand":[],"won":[],"legalMoves":[]},{"seat":1,"id":"u2","handCount":0,"annonce":0,"wonCount":0}]};

describe('onlineStore : match annulé (#228)', () => {
  it('un état annulé termine la partie, sans forfait', async () => {
    const ws = await openSocket();
    useOnlineStore.setState({ status: 'playing' });

    ws.onmessage?.({ data: JSON.stringify({ t: 'state', state: CANCELLED_SNAPSHOT }) });
    const st = useOnlineStore.getState();
    expect(st.status).toBe('over');
    expect(st.cancelled).toBe(true);
    expect(st.forfeit).toBeNull();
  });
});

describe('onlineStore : tournoi (#345)', () => {
  const sent = (ws: FakeWebSocket) => ws.send.mock.calls.map(([raw]) => JSON.parse(raw as string));
  const lastSent = (ws: FakeWebSocket) => { const all = sent(ws); return all[all.length - 1]; };

  it('rejoint la file du tournoi, garde le tournoi, et « partie suivante » y retourne', async () => {
    const ws = await openSocket();
    useOnlineStore.getState().findTournamentGame('T1', 'tok');
    expect(lastSent(ws)).toEqual({ t: 'queue', action: 'join', tournamentId: 'T1' });
    expect(useOnlineStore.getState()).toMatchObject({ status: 'searching', tournamentId: 'T1' });

    ws.onmessage?.({ data: JSON.stringify({ t: 'queue', status: 'searching', variant: 'mondoubleau', tournamentId: 'T1' }) });
    expect(useOnlineStore.getState().variant).toBe('mondoubleau');
    ws.onmessage?.({ data: JSON.stringify({ t: 'matchFound', sessionId: 's', opponent: 'Bob', rated: true, tournamentId: 'T1' }) });
    expect(useOnlineStore.getState()).toMatchObject({ status: 'found', tournamentId: 'T1' });

    useOnlineStore.setState({ status: 'over' });
    useOnlineStore.getState().rematch('tok');
    expect(lastSent(ws)).toEqual({ t: 'queue', action: 'join', tournamentId: 'T1' });

    // Une recherche ordinaire oublie le tournoi.
    useOnlineStore.getState().findOpponent('classic', 'tok');
    expect(useOnlineStore.getState().tournamentId).toBeNull();
    expect(lastSent(ws)).toEqual({ t: 'queue', action: 'join', variant: 'classic' });
  });

  it('file fermée en fin de tournoi : message de fin, sans erreur de connexion', async () => {
    const ws = await openSocket();
    useOnlineStore.getState().findTournamentGame('T1', 'tok');
    ws.onmessage?.({ data: JSON.stringify({ t: 'queue', status: 'closed', reason: 'tournament-over', tournamentId: 'T1' }) });
    expect(useOnlineStore.getState()).toMatchObject({ status: 'error', tournamentOver: true });
    expect(useOnlineStore.getState().error).toMatch(/tournoi est terminé/);
  });
});

describe('onlineStore : chat en partie (#360)', () => {
  const push = (ws: FakeWebSocket, msg: object) => ws.onmessage?.({ data: JSON.stringify(msg) });

  it('reçoit, compte les non-lus panneau fermé, ignore les doublons, envoie le texte', async () => {
    const ws = await openSocket();
    push(ws, { t: 'matchFound', opponent: 'Bob' });
    push(ws, { t: 'chat', id: '1', mine: false, text: 'Bonne partie !', at: 1 });
    push(ws, { t: 'chat', id: '1', mine: false, text: 'Bonne partie !', at: 1 });
    expect(useOnlineStore.getState().chat).toHaveLength(1);
    expect(useOnlineStore.getState().chatUnread).toBe(1);

    useOnlineStore.getState().setChatOpen(true);
    expect(useOnlineStore.getState().chatUnread).toBe(0);
    push(ws, { t: 'chat', id: '2', mine: false, text: 'Merci', at: 2 });
    expect(useOnlineStore.getState().chatUnread).toBe(0);

    useOnlineStore.getState().sendChat('  Bien joué  ');
    expect(ws.send).toHaveBeenLastCalledWith(JSON.stringify({ t: 'chat', text: 'Bien joué' }));
  });

  it('refus du serveur affiché ; historique repris ; vidé à la partie suivante', async () => {
    const ws = await openSocket();
    push(ws, { t: 'matchFound', opponent: 'Bob' });
    push(ws, { t: 'chatRefused', reason: 'insult', error: 'Message refusé : il contient un terme interdit.' });
    expect(useOnlineStore.getState().chatNotice).toMatch(/terme interdit/);

    push(ws, { t: 'chatHistory', messages: [{ id: '5', mine: true, text: 'Salut', at: 1 }] });
    expect(useOnlineStore.getState().chat.map(m => m.text)).toEqual(['Salut']);

    push(ws, { t: 'matchFound', opponent: 'Carl' });
    expect(useOnlineStore.getState()).toMatchObject({ chat: [], chatUnread: 0, chatNotice: null, chatOpen: false });
  });
});

describe('onlineStore : jouer contre l’ordinateur en attendant (#367)', () => {
  const push = (ws: FakeWebSocket, msg: object) => ws.onmessage?.({ data: JSON.stringify(msg) });
  const sent = (ws: FakeWebSocket) => ws.send.mock.calls.map(c => JSON.parse(c[0] as string));
  const proposal = { t: 'matchProposal', proposalId: 'p1', opponent: 'Bob', variant: 'classic', rated: true, deadline: Date.now() + 30000, confirm: true };

  async function searching() {
    const ws = await openSocket();
    useOnlineStore.getState().findOpponent('classic', 'tok');
    push(ws, { t: 'queue', status: 'searching', variant: 'classic' });
    return ws;
  }

  afterEach(() => { useGameStore.getState().quitGame(); useNotificationStore.setState({ toast: null }); });

  it('signale l’état « occupé » au serveur, seulement quand il change', async () => {
    const ws = await searching();
    useOnlineStore.getState().setAway(true);
    useOnlineStore.getState().setAway(true);
    useOnlineStore.getState().setAway(false);
    expect(sent(ws).filter(m => m.action === 'away')).toEqual([
      { t: 'queue', action: 'away', away: true },
      { t: 'queue', action: 'away', away: false },
    ]);
  });

  it('proposition confirmée : la partie en ligne remplace la partie locale', async () => {
    const ws = await searching();
    useGameStore.getState().startGame({ mode: 'ai', variant: 'classic', playerCount: 2, diff: 'normal', target: 3, names: ['Moi', 'Ordinateur'] });
    useOnlineStore.getState().setAway(true);
    push(ws, proposal);
    expect(useOnlineStore.getState().proposal).toMatchObject({ id: 'p1', opponent: 'Bob', confirm: true, accepted: false });

    useOnlineStore.getState().acceptProposal();
    expect(sent(ws).pop()).toEqual({ t: 'queue', action: 'accept', proposalId: 'p1' });
    expect(useOnlineStore.getState().proposal?.accepted).toBe(true);

    push(ws, { t: 'matchFound', opponent: 'Bob', rated: true });
    expect(useGameStore.getState().game).toBeNull();
    expect(useOnlineStore.getState()).toMatchObject({ status: 'found', proposal: null, away: false });
  });

  it('refus : la recherche s’arrête, la partie locale continue', async () => {
    const ws = await searching();
    useGameStore.getState().startGame({ mode: 'ai', variant: 'classic', playerCount: 2, diff: 'normal', target: 3, names: ['Moi', 'Ordinateur'] });
    push(ws, proposal);
    useOnlineStore.getState().declineProposal();
    expect(sent(ws).pop()).toEqual({ t: 'queue', action: 'decline' });
    expect(useOnlineStore.getState()).toMatchObject({ status: 'idle', proposal: null });
    expect(useGameStore.getState().game).not.toBeNull();
  });

  it('adversaire sans réponse : retour en file avec un message ; échéance de notre côté : recherche arrêtée', async () => {
    const ws = await searching();
    push(ws, { ...proposal, confirm: false });
    expect(useOnlineStore.getState().proposal?.accepted).toBe(true);
    push(ws, { t: 'queue', status: 'searching', variant: 'classic', requeued: true });
    expect(useOnlineStore.getState()).toMatchObject({ status: 'searching', proposal: null });
    expect(useNotificationStore.getState().toast).toMatch(/Bob n’a pas confirmé/);

    push(ws, proposal);
    push(ws, { t: 'queue', status: 'left', reason: 'expired' });
    expect(useOnlineStore.getState()).toMatchObject({ status: 'idle', proposal: null });
    expect(useNotificationStore.getState().toast).toMatch(/recherche d’adversaire est arrêtée/);
  });

  it('connexion perdue pendant la partie locale : pas d’écran d’erreur', async () => {
    const ws = await searching();
    useOnlineStore.getState().setAway(true);
    ws.onclose?.({ code: 1006 });
    expect(useOnlineStore.getState().status).toBe('idle');
    expect(useNotificationStore.getState().toast).toMatch(/Connexion perdue/);
  });
});

describe('onlineStore : jouer contre l’ordinateur en attendant (#367)', () => {
  const push = (ws: FakeWebSocket, msg: object) => ws.onmessage?.({ data: JSON.stringify(msg) });
  const sent = (ws: FakeWebSocket) => ws.send.mock.calls.map(c => JSON.parse(c[0] as string));
  const proposal = { t: 'matchProposal', proposalId: 'p1', opponent: 'Bob', rated: true, variant: 'classic', deadline: Date.now() + 30000, confirm: true };

  async function searching() {
    const ws = await openSocket();
    useOnlineStore.getState().findOpponent('classic', 'tok');
    push(ws, { t: 'queue', status: 'searching', variant: 'classic' });
    return ws;
  }

  it('signale l’état occupé au serveur, une fois par changement, hors tournoi', async () => {
    const ws = await searching();
    useOnlineStore.getState().setAway(true);
    useOnlineStore.getState().setAway(true);
    useOnlineStore.getState().setAway(false);
    expect(sent(ws).filter(m => m.action === 'away')).toEqual([
      { t: 'queue', action: 'away', away: true },
      { t: 'queue', action: 'away', away: false },
    ]);
    useOnlineStore.setState({ tournamentId: 'T1' });
    useOnlineStore.getState().setAway(true);
    expect(sent(ws).filter(m => m.action === 'away')).toHaveLength(2);
  });

  it('confirmer : envoie l’acceptation ; matchFound ferme la partie contre l’ordinateur', async () => {
    const ws = await searching();
    useGameStore.getState().startGame({ mode: 'ai', variant: 'classic', playerCount: 2, diff: 'normal', target: 3, names: ['Moi', 'Ordinateur'] });
    useOnlineStore.getState().setAway(true);
    push(ws, proposal);
    expect(useOnlineStore.getState().proposal).toMatchObject({ id: 'p1', opponent: 'Bob', confirm: true, accepted: false });

    useOnlineStore.getState().acceptProposal();
    expect(sent(ws).pop()).toEqual({ t: 'queue', action: 'accept', proposalId: 'p1' });
    expect(useOnlineStore.getState().proposal?.accepted).toBe(true);

    push(ws, { t: 'matchFound', opponent: 'Bob', rated: true });
    expect(useGameStore.getState().game).toBeNull();
    expect(useOnlineStore.getState()).toMatchObject({ status: 'found', proposal: null, away: false });
  });

  it('refuser : la recherche s’arrête, la partie locale continue', async () => {
    const ws = await searching();
    useGameStore.getState().startGame({ mode: 'ai', variant: 'classic', playerCount: 2, diff: 'normal', target: 3, names: ['Moi', 'Ordinateur'] });
    useOnlineStore.getState().setAway(true);
    push(ws, proposal);
    useOnlineStore.getState().declineProposal();
    expect(sent(ws).pop()).toEqual({ t: 'queue', action: 'decline' });
    expect(useOnlineStore.getState()).toMatchObject({ status: 'idle', proposal: null, away: false });
    expect(useGameStore.getState().game).not.toBeNull();
    useGameStore.getState().quitGame();
  });

  it('l’adversaire ne confirme pas : retour en recherche ; sans réponse : recherche arrêtée', async () => {
    const ws = await searching();
    push(ws, { ...proposal, confirm: false });
    expect(useOnlineStore.getState().proposal).toMatchObject({ confirm: false, accepted: true });
    push(ws, { t: 'queue', status: 'searching', variant: 'classic', requeued: true });
    expect(useOnlineStore.getState()).toMatchObject({ status: 'searching', proposal: null });
    expect(useNotificationStore.getState().toast).toMatch(/Bob n’a pas confirmé/);

    push(ws, proposal);
    push(ws, { t: 'queue', status: 'left', reason: 'expired' });
    expect(useOnlineStore.getState()).toMatchObject({ status: 'idle', proposal: null });
    expect(useNotificationStore.getState().toast).toMatch(/Sans réponse/);
  });

  it('connexion perdue pendant la partie contre l’ordinateur : pas d’écran d’erreur', async () => {
    const ws = await searching();
    useOnlineStore.getState().setAway(true);
    ws.onclose?.({ code: 1006 });
    expect(useOnlineStore.getState()).toMatchObject({ status: 'idle', away: false });
    expect(useNotificationStore.getState().toast).toMatch(/Connexion perdue/);
  });
});
