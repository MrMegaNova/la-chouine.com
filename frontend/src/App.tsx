import { useEffect } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuthStore } from '@/store/authStore';
import { useGameStore } from '@/store/gameStore';
import { useOnlineStore } from '@/store/onlineStore';
import { useNotificationStore } from '@/store/notificationStore';
import { Header } from '@/components/layout/Header';
import { GameTable } from '@/components/game/GameTable';
import { OnlinePvP } from '@/components/game/OnlinePvP';
import { ChallengeOverlay } from '@/components/game/ChallengeOverlay';
import { Footer } from '@/components/layout/Footer';
import Home from '@/pages/Home';
import About from '@/pages/About';
import Play from '@/pages/Play';
import Login from '@/pages/Login';
import OAuthReturn from '@/pages/OAuthReturn';
import ResetPassword from '@/pages/ResetPassword';
import VerifyEmail from '@/pages/VerifyEmail';
import Invitation from '@/pages/Invitation';
import Friends from '@/pages/Friends';
import Profile from '@/pages/Profile';
import PlayerProfile from '@/pages/PlayerProfile';
import Rules from '@/pages/Rules';
import Privacy from '@/pages/Privacy';
import Admin from '@/pages/Admin';
import Tournaments from '@/pages/Tournaments';
import Tournament from '@/pages/Tournament';
import { usePageMeta } from '@/seo/usePageMeta';
import { useVisitTracking } from '@/analytics/trackVisit';
import { useJourneyEvents } from '@/analytics/gameEvents';
import { applyPendingUpdate } from '@/pwa/serviceWorker';
import { unlockAudio } from '@/sound/sounds';
import { flushGuestMatches } from '@/game/guestMatches';
import '@/styles/main.scss';
import { ModerationNotice } from '@/components/ModerationNotice';

export default function App() {
  const { restoreSession, token } = useAuthStore();
  const userId = useAuthStore(s => s.user?.id);
  const { game } = useGameStore();
  const onlineStatus = useOnlineStore(s => s.status);
  const { connectPresence, disconnectPresence } = useOnlineStore();

  useEffect(() => { restoreSession(); }, []);

  // Effets sonores (#155) : les navigateurs bloquent le son jusqu'à un geste du
  // joueur. Le premier toucher ou clic réveille l'audio.
  useEffect(() => {
    const unlock = () => unlockAudio();
    window.addEventListener('pointerdown', unlock, { capture: true });
    return () => window.removeEventListener('pointerdown', unlock, { capture: true });
  }, []);

  // Présence (#43) : socket ouvert tant que l'utilisateur est connecté — il
  // alimente le compteur de joueurs en ligne et sert de canal de reprise si
  // une partie était en cours (le serveur repousse l'état à la connexion).
  useEffect(() => {
    if (token) connectPresence(token);
    else disconnectPresence();
  }, [token]);

  // Parties jouées sans compte (#290) : ajoutées à l'historique dès la connexion.
  useEffect(() => {
    if (!token || !userId) return;
    flushGuestMatches(token, userId).then(saved => {
      if (saved === 0) return;
      useNotificationStore.getState().showToast(saved === 1
        ? '🏆 Votre partie a été ajoutée à votre historique.'
        : `🏆 Vos ${saved} parties ont été ajoutées à votre historique.`);
      useAuthStore.getState().refreshUser();
    });
  }, [token, userId]);

  // Badge d'invitations ami (#44) : chargé à la connexion et au retour sur
  // l'onglet (les invitations reçues hors ligne n'ont pas de notification WS).
  useEffect(() => {
    const { refresh, reset } = useNotificationStore.getState();
    if (!token) { reset(); return; }
    refresh(token);
    const onFocus = () => refresh(token);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [token]);

  // Pages « pleine page » qui ne doivent JAMAIS être recouvertes par l'overlay de
  // partie. Le profil public ouvert dans un nouvel onglet pendant une partie en
  // est le cas type (#211) : sans ça, la table (PvP repris via la présence)
  // s'afficherait dans le nouvel onglet et masquerait la page.
  const location = useLocation();
  usePageMeta(location.pathname);
  useVisitTracking(); // mesure d'audience (#311)
  useJourneyEvents(); // parcours : actions de jeu et erreurs (#368)
  const standalonePage = location.pathname.startsWith('/joueur/') || location.pathname.startsWith('/invitation/')
    || location.pathname.startsWith('/i/');

  // Le header est masqué dès qu'une table (locale ou en ligne) occupe l'écran.
  const tableActive = !standalonePage && (!!game || onlineStatus !== 'idle');

  // Nouvelle version déployée (#212) : rechargement au changement de page ou en
  // quittant la table, pour ne jamais couper une partie ni une saisie en cours.
  useEffect(() => {
    if (!tableActive) applyPendingUpdate();
  }, [location.pathname, tableActive]);

  return (
    <>
      {!tableActive && <Header />}
      {!tableActive && <ModerationNotice />}
      <main style={{ flex: 1 }}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/jouer" element={<Play />} />
          <Route path="/jeu" element={game ? null : <Navigate to="/jouer" replace />} />
          {/* Déjà connecté → pas de page de connexion (#112), retour à l'accueil. */}
          <Route path="/connexion" element={token ? <Navigate to="/" replace /> : <Login />} />
          {/* Retour de Google, Facebook ou Apple. */}
          <Route path="/connexion/retour" element={<OAuthReturn />} />
          <Route path="/amis" element={<Friends />} />
          <Route path="/profil" element={<Profile />} />
          <Route path="/joueur/:id" element={<PlayerProfile />} />
          <Route path="/regles" element={<Rules />} />
          <Route path="/a-propos" element={<About />} />
          <Route path="/confidentialite" element={<Privacy />} />
          <Route path="/admin/:tab?" element={<Admin />} />
          <Route path="/tournois" element={<Tournaments />} />
          <Route path="/tournois/:id" element={<Tournament />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route path="/i/:code" element={<Invitation />} />
          {/* Ancien format de lien (#295), toujours valide. */}
          <Route path="/invitation/:code" element={<Invitation />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      {/* Footer global (#88) — masqué pendant une partie (overlay plein écran). */}
      {!tableActive && <Footer />}
      {/* Overlays de partie supprimés sur une page pleine page (#211) : sinon le
          profil ouvert en nouvel onglet pendant une partie serait recouvert. */}
      {!standalonePage && game && <GameTable />}
      {!standalonePage && <OnlinePvP />}
      <ChallengeOverlay />
      <NotificationToast />
    </>
  );
}

// Toast global des notifications (#44) — invitations ami, etc. Disparaît seul.
function NotificationToast() {
  const toast = useNotificationStore(s => s.toast);
  const clearToast = useNotificationStore(s => s.clearToast);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(clearToast, 5000);
    return () => clearTimeout(id);
  }, [toast]);

  if (!toast) return null;
  return (
    <div
      role="status"
      onClick={clearToast}
      style={{
        position: 'fixed', top: 14, right: 14, zIndex: 90, cursor: 'pointer',
        padding: '10px 18px', borderRadius: 12, border: '1px solid var(--gold)',
        background: '#102a20', color: 'var(--cream)', fontSize: 14, maxWidth: '88vw',
        boxShadow: '0 10px 30px -10px rgba(0,0,0,.6)',
      }}
    >
      {toast}
    </div>
  );
}
