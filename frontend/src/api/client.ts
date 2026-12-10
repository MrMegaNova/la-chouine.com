const BASE = '/api';

// Délai max d'une requête (#131) : sans borne, un backend qui ne répond pas
// laisse l'UI en chargement infini (le `catch` ne couvre que l'échec réseau
// immédiat). `AbortSignal.timeout` annule la requête au-delà de ce délai.
const TIMEOUT_MS = 10_000;

interface ApiResponse<T> {
  ok: boolean;
  status: number;
  data: T;
}

async function apiCall<T = Record<string, unknown>>(
  method: string,
  path: string,
  body?: unknown,
  token?: string | null
): Promise<ApiResponse<T>> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const res = await fetch(BASE + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const data = await res.json().catch(() => ({}) as T);
    return { ok: res.ok, status: res.status, data: data as T };
  } catch (err) {
    // `AbortSignal.timeout` rejette avec une DOMException `TimeoutError` :
    // message dédié pour distinguer un serveur lent d'un serveur injoignable.
    const error = err instanceof DOMException && err.name === 'TimeoutError'
      ? 'Délai dépassé.'
      : 'Serveur indisponible.';
    return { ok: false, status: 0, data: { error } as T };
  }
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

export interface RegisterPayload {
  username: string;
  email: string;
  password: string;
  // Champ-piège anti-bot (#86) : caché aux humains, vide en usage normal.
  website?: string;
  // Code du lien d'invitation (#295), ignoré par le serveur s'il est invalide.
  invitationCode?: string;
}
export interface LoginResponse {
  token: string;
  id: string;
  username: string;
}
export interface Achievement {
  code: string;
  unlockedAt: string;
  verified: boolean; // false : repose sur des parties locales déclarées (#279)
}
interface GameTally {
  wins: number;
  losses: number;
  plays: number;
}
// Résultats établis par le serveur (parties en ligne) ; `local` regroupe les
// résultats déclarés par le navigateur, jamais additionnés aux premiers (#279).
export interface PlayerStats extends GameTally {
  local: GameTally;
}
export interface MeResponse {
  id: string;
  username: string;
  email: string;
  joined: string;
  avatar: string | null;
  stats: PlayerStats;
  ratings: { classic: number; mondoubleau: number };
  achievements: Achievement[]; // badges débloqués (#217)
  isAdmin?: boolean;           // accès au tableau de bord (#311)
  hasPassword?: boolean;       // faux pour un compte créé avec Google, Facebook ou Apple
  providers?: OAuthProvider[]; // fournisseurs rattachés au compte
  tournamentEmails?: boolean;  // rappels par email des tournois (#345)
  tournamentAnnouncements?: boolean;  // annonce par email de chaque nouveau tournoi
  chatEnabled?: boolean;       // chat en partie en ligne (#360)
  moderation?: Moderation;     // sanctions en cours et notifications (#360)
}

// ─── Modération (#360) ───────────────────────────────────────────────────────

export type SanctionKind = 'warning' | 'mute' | 'suspend';
export interface SanctionNotice {
  id: string;
  kind: SanctionKind;
  endsAt: string | null;       // null : définitif (sans objet pour un avertissement)
  message: string | null;
  createdAt: string;
}
export interface Moderation {
  suspended: boolean;
  suspendedUntil: number | null;
  muted: boolean;
  mutedUntil: number | null;
  notices: SanctionNotice[];
}
export type ReportReason = 'insultes' | 'harcelement' | 'triche' | 'abandon' | 'autre';

export const reportsApi = {
  create: (input: { reason: ReportReason; comment: string }, token: string) =>
    apiCall<{ id: string; error?: string }>('POST', '/reports', input, token),
};

// ─── Connexion avec Google, Facebook ou Apple ────────────────────────────────

export type OAuthProvider = 'google' | 'facebook' | 'apple';

/** Lance la connexion : navigation complète vers le serveur, qui redirige. */
export function oauthStartUrl(provider: OAuthProvider, invitation?: string): string {
  const q = invitation ? `?invitation=${encodeURIComponent(invitation)}` : '';
  return `${BASE}/auth/oauth/${provider}${q}`;
}

export const oauthApi = {
  providers: () => apiCall<{ providers: OAuthProvider[] }>('GET', '/auth/oauth/providers'),
  exchange: (code: string) => apiCall<LoginResponse & { error?: string }>('POST', '/auth/oauth/exchange', { code }),
  signup: (code: string) =>
    apiCall<{ provider: OAuthProvider; suggestion: string; error?: string }>('GET', `/auth/oauth/signup?code=${encodeURIComponent(code)}`),
  complete: (code: string, username: string) =>
    apiCall<LoginResponse & { error?: string }>('POST', '/auth/oauth/complete', { code, username }),
};

export const authApi = {
  register: (p: RegisterPayload) =>
    apiCall<{ message: string; errors?: string[] }>('POST', '/auth/register', p),

  login: (username: string, password: string) =>
    apiCall<LoginResponse>('POST', '/auth/login', { username, password }),

  verifyEmail: (token: string) =>
    apiCall<{ message: string }>('GET', `/auth/verify-email?token=${encodeURIComponent(token)}`),

  forgotPassword: (email: string) =>
    apiCall<{ message: string }>('POST', '/auth/forgot-password', { email }),

  resetPassword: (token: string, password: string) =>
    apiCall<{ message: string }>('POST', '/auth/reset-password', { token, password }),
};

// ─── Users ────────────────────────────────────────────────────────────────────

export interface SearchUser {
  id: string;
  username: string;
  avatar: string | null;
  wins: number;
  plays: number;
  friendshipStatus: string | null;
  friendshipRequester: string | null;
}
export interface HistoryEntry {
  id: string;
  mode: string;
  variant: string;
  player_count: number;
  target_score: number;
  date: string;
  my_score: number | null;
  won: boolean | null;
  opponents: string | null;
}

// Profil public d'un autre joueur (#85) : pas d'email ni de donnée privée.
export interface PublicProfile {
  id: string;
  username: string;
  avatar: string | null;
  stats: PlayerStats;
  ratings: { classic: number; mondoubleau: number };
  achievements: Achievement[]; // badges débloqués (#217)
}

export const invitationsApi = {
  resolve: (code: string) =>
    apiCall<{ username: string }>('GET', `/invitations/${encodeURIComponent(code)}`),
};

export const usersApi = {
  sanctionSeen: (id: string, token: string) =>
    apiCall<{ ok: boolean; error?: string }>('POST', `/users/me/sanctions/${encodeURIComponent(id)}/seen`, undefined, token),
  setPreferences: (prefs: { tournamentEmails?: boolean; tournamentAnnouncements?: boolean; chatEnabled?: boolean }, token: string) =>
    apiCall<{ tournamentEmails: boolean; tournamentAnnouncements: boolean; chatEnabled: boolean; error?: string }>('PUT', '/users/me/preferences', prefs, token),

  invitation: (token: string) =>
    apiCall<{ url: string; invitedCount: number }>('GET', '/users/me/invitation', undefined, token),

  me: (token: string) => apiCall<MeResponse>('GET', '/users/me', undefined, token),

  publicProfile: (id: string, token: string) =>
    apiCall<PublicProfile & { error?: string }>(
      'GET', `/users/${encodeURIComponent(id)}`, undefined, token),

  search: (q: string, token: string) =>
    apiCall<SearchUser[]>('GET', `/users/search?q=${encodeURIComponent(q)}`, undefined, token),

  history: (token: string) =>
    apiCall<HistoryEntry[]>('GET', '/users/history', undefined, token),

  // Le serveur réémet un token frais : le changement révoque tous les JWT
  // antérieurs (#117), y compris celui de la session courante.
  changePassword: (currentPassword: string, newPassword: string, token: string) =>
    apiCall<{ message: string; token?: string; error?: string }>(
      'POST', '/users/me/password', { currentPassword, newPassword }, token),

  // Suppression définitive du compte (#238).
  /** Mot de passe, ou pseudo recopié pour un compte sans mot de passe. */
  deleteAccount: (confirm: { currentPassword?: string; confirmUsername?: string }, token: string) =>
    apiCall<{ message?: string; error?: string }>('DELETE', '/users/me', confirm, token),

  // Avatar (#87) : data URL (base64) d'une image redimensionnée côté client.
  setAvatar: (avatar: string, token: string) =>
    apiCall<{ avatar: string; error?: string }>('POST', '/users/me/avatar', { avatar }, token),
  removeAvatar: (token: string) =>
    apiCall<{ avatar: null }>('DELETE', '/users/me/avatar', undefined, token),
};

// ─── Friends ──────────────────────────────────────────────────────────────────

export interface Friend {
  id: string;
  username: string;
  avatar: string | null;
  wins: number;
  plays: number;
  online: boolean;
  inGame: boolean;
}
export interface FriendRequest {
  id: string;
  username: string;
  friendship_id: string;
}

export const friendsApi = {
  list: (token: string) => apiCall<Friend[]>('GET', '/friends', undefined, token),

  requests: (token: string) =>
    apiCall<FriendRequest[]>('GET', '/friends/requests', undefined, token),

  sendRequest: (targetId: string, token: string) =>
    apiCall<{ message: string }>('POST', '/friends/request', { targetId }, token),

  sendInvitationRequest: (inviteCode: string, token: string) =>
    apiCall<{ message: string }>('POST', '/friends/request', { inviteCode }, token),

  accept: (requesterId: string, token: string) =>
    apiCall<{ message: string }>('POST', '/friends/accept', { requesterId }, token),

  decline: (requesterId: string, token: string) =>
    apiCall<{ message: string }>('POST', '/friends/decline', { requesterId }, token),

  remove: (friendId: string, token: string) =>
    apiCall<{ message: string }>('DELETE', `/friends/${friendId}`, undefined, token),
};

// ─── Games ────────────────────────────────────────────────────────────────────

export interface SaveGamePayload {
  mode: string;
  variant: string;
  playerCount: number;
  targetScore: number;
  difficulty?: string;
  durationSec?: number; // temps de jeu, pour les statistiques (#311)
  players: Array<{
    userId: string | null;
    guestName: string | null;
    score: number | null;
    won: boolean | null;
  }>;
}

export const gamesApi = {
  save: (payload: SaveGamePayload, token: string) =>
    apiCall<{ id: string }>('POST', '/games', payload, token),
};

// ─── Présence ─────────────────────────────────────────────────────────────────

export const onlineApi = {
  // Compteurs publics de joueurs en ligne (#43) — pour les visiteurs sans
  // connexion WebSocket ; les connectés reçoivent les mêmes chiffres en push.
  get: () =>
    apiCall<{ online: number; inQueue: number; inGame: number }>('GET', '/online'),

  // Ticket éphémère pour ouvrir le WebSocket sans mettre le JWT dans l'URL
  // (#120). À redemander à chaque (re)connexion.
  wsTicket: (token: string) =>
    apiCall<{ ticket: string }>('POST', '/online/ws-ticket', undefined, token),
};

// ─── Mesure d'audience et tableau de bord (#311) ─────────────────────────────

export const visitsApi = {
  track: (payload: { path: string; referrer?: string; source?: string; visitId?: string; seq?: number }, token?: string | null) =>
    apiCall<Record<string, never>>('POST', '/visits', payload, token),
};

// Encart de la page d'accueil (#364).
export interface BannerText { eyebrow: string; headline: string; body: string }
export type PublicBanner = ({ enabled: true; version: number } & BannerText) | { enabled: false };
export type BannerEvent = 'share' | 'copy' | 'close';
export const siteApi = {
  banner: () => apiCall<PublicBanner>('GET', '/site/banner'),
  event: (kind: BannerEvent, version: number) =>
    apiCall<Record<string, never>>('POST', '/site/banner/events', { kind, version }),
};

export interface Ranked { label: string; visits: number; visitors: number }

export interface DashboardDay {
  day: string;
  signups: number;
  totalUsers: number;
  activePlayers: number;
  games: { online: number; ai: number; other: number };
  playMinutes: number;
}

export interface RecentVisit {
  at: string;
  path: string;
  device: 'mobile' | 'tablet' | 'desktop';
  ip: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  referrer: string | null;
  source: string | null;
  username: string | null;
}

// Tableau de bord en onglets (#363) : une réponse par onglet.
export interface HeatmapCell { dow: number; hour: number; games: number; online: number }
export interface OnlineEndCounts { normal: number; abandon: number; timeout: number; unknown: number }
export interface PlayTimeBucketCounts { under10: number; under60: number; under300: number; over300: number }
export interface LiveCounts { online: number; inQueue: number; inGame: number }
export interface Kpi { value: number; previous: number }
interface Stamp { days: number; generatedAt: string }

export interface AdminOverview extends Stamp {
  live: LiveCounts | null;
  kpis: { activePlayers: Kpi; onlineGames: Kpi; playMinutes: Kpi; signups: Kpi };
  todo: {
    openReports: number;
    oldestReport: { username: string; createdAt: string } | null;
    tournament: {
      id: string; title: string; startsAt: string; phase: TournamentPhase; players: number;
      announcements: { sent: number; total: number };
    } | null;
  };
  daily: Array<{ day: string; activePlayers: number; onlineGames: number }>;
}
export interface AdminPlayersStats extends Stamp {
  players: { total: number; verified: number; active1d: number; active7d: number; active30d: number };
  daily: DashboardDay[];
  retention: RetentionWeek[];
  playTimeBuckets: PlayTimeBucketCounts;
}
export interface AdminGamesStats extends Stamp {
  daily: DashboardDay[];
  playTime: { timedGames: number; totalMinutes: number; averageMinutes: number | null };
  /** Parties par jour de la semaine (1 = lundi) et heure de début, heure de Paris. */
  heatmap: HeatmapCell[];
  onlineEnds: OnlineEndCounts;
}
// Parcours des visiteurs (#368).
export interface JourneyGroup { label: string; visits: number; bounces: number; played: number; signups: number }
export interface LabelCount { label: string; count: number }
export interface AdminJourneys extends Stamp {
  eventRetentionDays: number;
  /** `tracked` : visites avec identifiant (les autres sont regroupées par jour). */
  totals: { visits: number; tracked: number; bounces: number; pages: number; medianMs: number | null };
  funnel: { visits: number; played: number; finished: number; replayed: number; signup: number; online: number };
  entries: Array<{ label: string; visits: number; bounces: number }>;
  exits: Array<{ label: string; exits: number; views: number }>;
  pageTimes: Array<{ label: string; views: number; medianMs: number }>;
  devices: JourneyGroup[];
  origins: JourneyGroup[];
  events: {
    games: Array<{ mode: string; difficulty: string | null; started: number; finished: number; quit: number; left: number; abandonMedianS: number | null }>;
    abandonMoments: LabelCount[];
    queue: {
      joins: number; found: number; left: number;
      leftBy: Array<{ how: 'cancel' | 'leave' | 'error'; count: number }>;
      foundMedianS: number | null; leftMedianS: number | null;
      leftWaits: LabelCount[];
    };
    homeClicks: LabelCount[];
    rulesOpens: LabelCount[];
    signups: { started: number; done: LabelCount[] };
    errors: Array<LabelCount & { last: string }>;
  };
}
export interface AdminAudience extends Stamp {
  ipRetentionDays: number;
  geoSource: string | null;
  visits: {
    totals: { visits: number; visitor_days: number };
    byDay: Array<{ day: string; visits: number; visitors: number }>;
    countries: Ranked[];
    cities: Ranked[];
    pages: Ranked[];
    referrers: Ranked[];
    devices: Ranked[];
    campaigns: Array<Ranked & { signups: number }>;
    recent: RecentVisit[];
  };
}
export interface ServerRelease { version: string; commit: string | null; startedAt: string }
export interface AdminBanner extends BannerText {
  enabled: boolean; version: number; since: string | null;
  stats: Record<BannerEvent, number>;
}
export interface AdminSite {
  server: ServerRelease;
  banner: AdminBanner & { defaults: BannerText; limits: Record<keyof BannerText, number> };
}
export interface ActiveSanction {
  id: string; kind: 'mute' | 'suspend'; endsAt: string | null; message: string | null; createdAt: string;
  user: { id: string; username: string };
}

export interface RetentionRate { eligible: number; returned: number }
export interface RetentionWeek { week: string; signups: number; d1: RetentionRate; d7: RetentionRate; d30: RetentionRate }

export type GameKind = 'ranked' | 'friendly' | 'ai' | 'local';
export type PlayerSort = 'minutes' | 'games' | 'wins' | 'lastGame' | 'createdAt' | 'username' | 'ratingClassic' | 'ratingMondoubleau';

export interface AdminPlayerRow {
  id: string;
  username: string;
  createdAt: string;
  lastGame: string | null;
  games: number;
  minutes: number;
  averageMinutes: number | null;
  byKind: Record<GameKind, number>;
  byVariant: { classic: number; mondoubleau: number };
  wins: number;
  losses: number;
  ratings: { classic: number; mondoubleau: number };
}

export interface AdminPlayers {
  days: number; sort: PlayerSort; dir: 'asc' | 'desc'; page: number; pageSize: number; total: number;
  players: AdminPlayerRow[];
}

export interface AdminPlayerSheet {
  days: number;
  player: { id: string; username: string; createdAt: string; emailVerified: boolean; ratings: { classic: number; mondoubleau: number } };
  daily: Array<{ day: string; games: number; minutes: number }>;
  recentGames: Array<{
    endedAt: string; kind: GameKind; variant: 'classic' | 'mondoubleau';
    endReason: 'normal' | 'abandon' | 'timeout' | null; minutes: number;
    won: boolean | null; score: number | null; ratingDelta: number | null; opponents: string | null;
  }>;
  record: PlayerRecord;
}

// Comportement en ligne d'un joueur, pour la modération (#360).
export interface AdminSanction {
  id: string;
  kind: SanctionKind;
  endsAt: string | null;
  message: string | null;
  reportId: string | null;
  createdAt: string;
  revokedAt: string | null;
  active: boolean;
}
export interface PlayerRecord {
  onlineGames: number;
  abandons: number;
  timeouts: number;
  chatMessages: number;
  refusedMessages: number;
  reportsReceived: number;
  sanctions: AdminSanction[];
}
export type ReportDecision = 'warning' | 'mute' | 'suspend' | 'dismiss';
export type SanctionDuration = '24h' | '7d' | '30d' | 'permanent';
interface UserRef { id: string; username: string }
export interface AdminReportItem {
  id: string;
  reason: ReportReason;
  comment: string | null;
  status: 'open' | 'closed';
  decision: ReportDecision | null;
  createdAt: string;
  decidedAt: string | null;
  reported: UserRef;
  reporter: UserRef | null;
}
export interface AdminReportDetail extends AdminReportItem {
  decidedBy: string | null;
  game: {
    id: string; variant: 'classic' | 'mondoubleau'; rated: boolean; tournament: boolean;
    startedAt: string; endedAt: string | null; endReason: 'normal' | 'abandon' | 'timeout' | null;
    players: Array<{ userId: string | null; username: string; score: number | null; won: boolean | null }>;
  } | null;
  messages: Array<{ id: string; senderId: string; username: string; text: string; refused: 'insult' | 'link' | 'contact' | null; at: string }>;
  record: PlayerRecord;
  otherReports: Array<{ id: string; reason: ReportReason; status: 'open' | 'closed'; decision: ReportDecision | null; createdAt: string; reporter: string | null }>;
}

export const adminApi = {
  overview: (days: number, token: string) =>
    apiCall<AdminOverview & { error?: string }>('GET', `/admin/overview?days=${days}`, undefined, token),
  playersStats: (days: number, token: string) =>
    apiCall<AdminPlayersStats & { error?: string }>('GET', `/admin/stats/players?days=${days}`, undefined, token),
  gamesStats: (days: number, token: string) =>
    apiCall<AdminGamesStats & { error?: string }>('GET', `/admin/stats/games?days=${days}`, undefined, token),
  journeys: (days: number, token: string) =>
    apiCall<AdminJourneys & { error?: string }>('GET', `/admin/stats/journeys?days=${days}`, undefined, token),
  audience: (days: number, token: string) =>
    apiCall<AdminAudience & { error?: string }>('GET', `/admin/stats/audience?days=${days}`, undefined, token),
  site: (token: string) =>
    apiCall<AdminSite & { error?: string }>('GET', '/admin/site', undefined, token),
  saveBanner: (banner: BannerText & { enabled: boolean }, token: string) =>
    apiCall<{ banner: AdminBanner; error?: string }>('PUT', '/admin/site/banner', banner, token),
  sanctions: (token: string) =>
    apiCall<{ sanctions: ActiveSanction[]; error?: string }>('GET', '/admin/sanctions', undefined, token),
  players: (params: { days: number; sort: PlayerSort; dir: 'asc' | 'desc'; page: number; q: string }, token: string) => {
    const qs = new URLSearchParams({
      days: String(params.days), sort: params.sort, dir: params.dir, page: String(params.page),
      ...(params.q ? { q: params.q } : {}),
    });
    return apiCall<AdminPlayers & { error?: string }>('GET', `/admin/players?${qs}`, undefined, token);
  },
  player: (id: string, days: number, token: string) =>
    apiCall<AdminPlayerSheet & { error?: string }>('GET', `/admin/players/${encodeURIComponent(id)}?days=${days}`, undefined, token),
  // Modération (#360)
  reports: (status: 'open' | 'closed', token: string) =>
    apiCall<{ status: string; counts: { open: number; closed: number }; reports: AdminReportItem[]; error?: string }>(
      'GET', `/admin/reports?status=${status}`, undefined, token),
  report: (id: string, token: string) =>
    apiCall<AdminReportDetail & { error?: string }>('GET', `/admin/reports/${encodeURIComponent(id)}`, undefined, token),
  decide: (id: string, input: { action: ReportDecision; duration?: SanctionDuration; message?: string }, token: string) =>
    apiCall<{ ok: boolean; error?: string }>('POST', `/admin/reports/${encodeURIComponent(id)}/decision`, input, token),
  revokeSanction: (id: string, token: string) =>
    apiCall<{ error?: string }>('POST', `/admin/sanctions/${encodeURIComponent(id)}/revoke`, undefined, token),
};

// ─── Tournois (#345) ──────────────────────────────────────────────────────────

export type TournamentPhase = 'upcoming' | 'running' | 'closing' | 'finished' | 'cancelled';

export interface Tournament {
  id: string;
  title: string;
  variant: 'classic' | 'mondoubleau';
  startsAt: string;
  endsAt: string;
  durationMin: number;
  weekly: boolean;
  status: 'scheduled' | 'finished' | 'cancelled';
  phase: TournamentPhase;
  players: number;
  registered?: boolean;
}

export interface Standing {
  rank: number;
  userId: string;
  username: string;
  avatar: string | null;
  points: number;
  games: number;
  wins: number;
  chouines: number;
}

export interface TournamentPoints { win: number; loss: number; chouine: number }

export interface TournamentInput {
  title: string;
  variant: 'classic' | 'mondoubleau';
  startsAt: string;
  durationMin: number;
  weekly: boolean;
}

export const tournamentsApi = {
  list: (token?: string | null) =>
    apiCall<{ points: TournamentPoints; open: Tournament[]; past: Array<Tournament & { podium: Standing[] }>; error?: string }>(
      'GET', '/tournaments', undefined, token),
  get: (id: string, token?: string | null) =>
    apiCall<{ points: TournamentPoints; tournament: Tournament & { standings: Standing[] }; error?: string }>(
      'GET', `/tournaments/${encodeURIComponent(id)}`, undefined, token),
  register: (id: string, token: string) =>
    apiCall<{ error?: string }>('POST', `/tournaments/${encodeURIComponent(id)}/registration`, undefined, token),
  unregister: (id: string, token: string) =>
    apiCall<{ error?: string }>('DELETE', `/tournaments/${encodeURIComponent(id)}/registration`, undefined, token),

  adminList: (token: string) =>
    apiCall<{ tournaments: Tournament[]; error?: string }>('GET', '/admin/tournaments', undefined, token),
  create: (input: TournamentInput, token: string) =>
    apiCall<{ id: string; error?: string }>('POST', '/admin/tournaments', input, token),
  update: (id: string, input: TournamentInput, token: string) =>
    apiCall<{ error?: string }>('PUT', `/admin/tournaments/${encodeURIComponent(id)}`, input, token),
  cancel: (id: string, token: string) =>
    apiCall<{ error?: string }>('POST', `/admin/tournaments/${encodeURIComponent(id)}/cancel`, undefined, token),
};
