import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuthStore } from '@/store/authStore';
import { useOnlineStore } from '@/store/onlineStore';
import { usersApi, type HistoryEntry, type OAuthProvider } from '@/api/client';
import { EyeToggle, PasswordChecklist, passwordValid } from '@/components/auth/password';
import { AvatarContent } from '@/components/Avatar';
import { Achievements } from '@/components/Achievements';
import { GameStats } from '@/components/GameStats';

export default function Profile() {
  const { user, token, logout, refreshUser } = useAuthStore();
  const navigate = useNavigate();
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  // Suppression en cours (#238) : la session peut tomber avant la réponse (socket
  // fermé par le serveur), et la fin du parcours mène à l'accueil, pas à la connexion.
  const deleting = useRef(false);

  useEffect(() => {
    if (!token) { if (!deleting.current) navigate('/connexion'); return; }
    refreshUser();
    if (token) usersApi.history(token).then(({ ok, data }) => { if (ok) setHistory(data); });
  }, [token]);

  const handleLogout = () => { logout(); navigate('/'); };

  if (!user) return null;

  const joined = new Date(user.joined).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });

  return (
    <div className="wrap" style={{ paddingTop: 36, paddingBottom: 60 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 18, marginBottom: 26, flexWrap: 'wrap' }}>
        <AvatarEditor />
        <div style={{ minWidth: 0 }}>
          <h2 className="section-title" style={{ margin: 0 }}>{user.username}</h2>
          <p className="section-sub" style={{ margin: 0 }}>Membre depuis {joined}</p>
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {user.isAdmin && <Link to="/admin" className="btn btn--gold btn--sm">Tableau de bord</Link>}
          <button className="btn btn--ghost btn--sm" onClick={handleLogout}>Se déconnecter</button>
        </div>
      </div>

      <GameStats stats={user.stats} />

      <div style={{ display: 'flex', gap: 26, marginBottom: 30, flexWrap: 'wrap' }}>
        {[
          [user.ratings.classic, 'Elo Classique'],
          [user.ratings.mondoubleau, 'Elo Mondoubleau'],
        ].map(([v, l]) => (
          <div key={String(l)}>
            <b style={{ fontFamily: 'var(--serif)', fontSize: 30, color: 'var(--gold-soft)', fontWeight: 900, display: 'block', lineHeight: 1 }}>{v}</b>
            <span style={{ fontSize: 'var(--fs-small)', textTransform: 'uppercase', letterSpacing: 1, opacity: .85 }}>{l}</span>
          </div>
        ))}
      </div>

      <Achievements unlocked={user.achievements ?? []} />

      <ChangePasswordSection />

      <TournamentEmailsSection />

      <ChatSection />

      <h3 style={{ fontFamily: 'var(--serif)', fontSize: 24, marginBottom: 14 }}>Historique des parties</h3>
      {history.length === 0 ? (
        <div className="list-empty">Aucune partie jouée. <a href="/jouer" style={{ color: 'var(--gold-soft)' }}>Lancez-en une !</a></div>
      ) : (
        <div className="list">
          {history.map(g => {
            const dt = new Date(g.date).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
            const mode = { ai: 'Ordinateur', local: 'Local', friend: 'Ami', online: 'En ligne' }[g.mode] || g.mode;
            const vLabel = g.variant === 'mondoubleau' ? ' · Mondoubleau' : '';
            const declared = g.mode === 'online' ? '' : ' · Résultat déclaré'; // #279
            return (
              <div key={g.id} className="list-row">
                <div className="list-row__avatar">{g.won ? '🏆' : '·'}</div>
                <div className="list-row__meta">
                  <b className="list-row__name">vs {g.opponents ?? '?'}</b>
                  <span className="list-row__sub">{mode} · {g.player_count}J{vLabel} · {dt}{declared}</span>
                </div>
                <div className="list-row__actions">
                  <span className={`badge ${g.won ? 'badge--win' : 'badge--loss'}`}>
                    {g.my_score ?? ''} pts
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <DeleteAccountSection deleting={deleting} />
    </div>
  );
}

// Redimensionne une image en carré 128×128 (recadrage centré) et l'encode en
// data URL JPEG — petit, sans EXIF (ré-encodage canvas), prêt à stocker (#87).
function fileToAvatar(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const SIZE = 128;
      const canvas = document.createElement('canvas');
      canvas.width = SIZE; canvas.height = SIZE;
      const ctx = canvas.getContext('2d');
      if (!ctx) { reject(new Error('Canvas indisponible.')); return; }
      const min = Math.min(img.width, img.height);
      const sx = (img.width - min) / 2;
      const sy = (img.height - min) / 2;
      ctx.drawImage(img, sx, sy, min, min, 0, 0, SIZE, SIZE);
      URL.revokeObjectURL(img.src);
      resolve(canvas.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(img.src); reject(new Error('Image illisible.')); };
    img.src = URL.createObjectURL(file);
  });
}

// Avatar de l'utilisateur (#87) : aperçu + upload (redimensionné côté client)
// + retrait. La mise à jour du store propage l'avatar au header instantanément.
function AvatarEditor() {
  const { user, token } = useAuthStore();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!user) return null;

  const onPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // permet de reprendre le même fichier après un retrait
    if (!file || !token) return;
    if (!/^image\/(png|jpe?g|webp)$/.test(file.type)) { setError('Format non supporté (png, jpg, webp).'); return; }
    setError(''); setBusy(true);
    try {
      const avatar = await fileToAvatar(file);
      const { ok, data } = await usersApi.setAvatar(avatar, token);
      if (!ok) { setError(data.error ?? 'Échec de l’envoi.'); return; }
      useAuthStore.setState(s => ({ user: s.user ? { ...s.user, avatar: data.avatar } : s.user }));
    } catch {
      setError('Image illisible.');
    } finally {
      setBusy(false);
    }
  };

  const onRemove = async () => {
    if (!token) return;
    setBusy(true); setError('');
    const { ok } = await usersApi.removeAvatar(token);
    if (ok) useAuthStore.setState(s => ({ user: s.user ? { ...s.user, avatar: null } : s.user }));
    setBusy(false);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
      <div className="list-row__avatar" style={{ width: 64, height: 64, fontSize: 26, borderRadius: '50%' }}>
        <AvatarContent src={user.avatar} name={user.username} />
      </div>
      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" onChange={onPick} style={{ display: 'none' }} />
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => fileRef.current?.click()}>
          {busy ? '…' : user.avatar ? 'Changer' : 'Ajouter une photo'}
        </button>
        {user.avatar && (
          <button className="btn btn--ghost btn--sm" disabled={busy} onClick={onRemove} aria-label="Retirer la photo de profil">✕</button>
        )}
      </div>
      {error && <span className="form-error" style={{ margin: 0 }}>{error}</span>}
    </div>
  );
}

const PROVIDER_LABELS: Record<OAuthProvider, string> = { google: 'Google', facebook: 'Facebook', apple: 'Apple' };

// Changement de mot de passe par l'utilisateur connecté (#108).
function ChangePasswordSection() {
  const { token, user } = useAuthStore();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNext, setShowNext] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(false);

  const submit = async () => {
    setError(''); setSuccess('');
    if (!current) { setError('Saisissez votre mot de passe actuel.'); return; }
    if (!passwordValid(next)) { setError('Le nouveau mot de passe ne respecte pas toutes les règles.'); return; }
    if (next === current) { setError('Le nouveau mot de passe doit être différent de l\'actuel.'); return; }
    if (!token) return;
    setLoading(true);
    const { ok, data } = await usersApi.changePassword(current, next, token);
    setLoading(false);
    if (!ok) { setError(data.error ?? 'Erreur.'); return; }
    // Le changement révoque tous les anciens tokens (#117) : adopter le token
    // frais réémis par le serveur pour rester connecté.
    if (data.token) useAuthStore.setState({ token: data.token });
    setSuccess('Mot de passe modifié.');
    setCurrent(''); setNext(''); setShowCurrent(false); setShowNext(false);
  };

  return (
    <div className="panel" style={{ marginBottom: 30, maxWidth: 460 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <h3 style={{ fontFamily: 'var(--serif)', fontSize: 22, margin: 0, flex: 1 }}>🔒 Sécurité</h3>
        {user?.hasPassword !== false && (
          <button className="btn btn--ghost btn--sm" onClick={() => { setOpen(o => !o); setError(''); setSuccess(''); }}>
            {open ? 'Fermer' : 'Changer mon mot de passe'}
          </button>
        )}
      </div>
      {user?.providers && user.providers.length > 0 && (
        <p style={{ marginTop: 10, fontSize: 15 }}>
          Connexion avec {user.providers.map(p => PROVIDER_LABELS[p]).join(', ')}.
        </p>
      )}
      {user?.hasPassword === false && (
        <p style={{ marginTop: 6, fontSize: 15, opacity: 0.85 }}>
          Pas encore de mot de passe. Pour vous connecter aussi avec votre pseudo, créez-en un avec
          « Mot de passe oublié » sur la page de connexion.
        </p>
      )}

      {open && (
        <div style={{ marginTop: 14 }}>
          <div className="field">
            <label>Mot de passe actuel</label>
            <div style={{ position: 'relative' }}>
              <input type={showCurrent ? 'text' : 'password'} value={current}
                onChange={e => setCurrent(e.target.value)} placeholder="••••••••"
                style={{ paddingRight: 48, width: '100%' }} />
              <EyeToggle shown={showCurrent} onToggle={() => setShowCurrent(s => !s)} />
            </div>
          </div>
          <div className="field">
            <label>Nouveau mot de passe</label>
            <div style={{ position: 'relative' }}>
              <input type={showNext ? 'text' : 'password'} value={next}
                onChange={e => setNext(e.target.value)} placeholder="••••••••"
                style={{ paddingRight: 48, width: '100%' }}
                onKeyDown={e => e.key === 'Enter' && submit()} />
              <EyeToggle shown={showNext} onToggle={() => setShowNext(s => !s)} />
            </div>
            <PasswordChecklist password={next} />
          </div>

          {error && <p className="form-error">{error}</p>}
          {success && <p className="form-ok" style={{ marginBottom: 8 }}>{success}</p>}

          <button className="btn btn--gold btn--full" disabled={loading} onClick={submit}>
            {loading ? '…' : 'Valider le changement'}
          </button>
        </div>
      )}
    </div>
  );
}

// Suppression définitive du compte (RGPD, #238) : mot de passe + confirmation
// explicite. Après succès : déconnexion et retour à l'accueil.
function DeleteAccountSection({ deleting }: { deleting: React.MutableRefObject<boolean> }) {
  const { token, logout, user } = useAuthStore();
  // Compte créé avec Google, Facebook ou Apple, sans mot de passe : on recopie son pseudo.
  const byUsername = user?.hasPassword === false;
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const close = () => {
    setOpen(false); setPassword(''); setShowPassword(false); setConfirmed(false); setError('');
  };

  const submit = async () => {
    if (!token || !password || !confirmed || loading) return;
    setError(''); setLoading(true);
    deleting.current = true;
    const { ok, status, data } = await usersApi.deleteAccount(
      byUsername ? { confirmUsername: password } : { currentPassword: password }, token);
    // Sans réponse exploitable, un 401 ou une session déjà fermée par le serveur
    // indiquent que le compte n'existe plus : même sortie qu'un succès.
    if (ok || status === 401 || !useAuthStore.getState().token) {
      useOnlineStore.getState().forgetSession();
      logout();
      navigate('/', { replace: true });
      return;
    }
    deleting.current = false;
    setLoading(false);
    setError(data.error ?? 'Erreur.');
  };

  return (
    <div className="panel" style={{ marginTop: 30, maxWidth: 460 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <h3 style={{ fontFamily: 'var(--serif)', fontSize: 22, margin: 0, flex: 1 }}>Zone de danger</h3>
        <button className="btn btn--ghost btn--sm" onClick={() => (open ? close() : setOpen(true))}>
          {open ? 'Annuler' : 'Supprimer mon compte'}
        </button>
      </div>

      {open && (
        <form style={{ marginTop: 14 }} onSubmit={e => { e.preventDefault(); submit(); }}>
          <p style={{ marginBottom: 8 }}>La suppression est immédiate et définitive :</p>
          <ul style={{ margin: '0 0 12px', paddingLeft: 18 }}>
            <li>votre email, votre mot de passe, votre photo, votre Elo, vos amis et vos badges sont effacés ;</li>
            <li>si une partie en ligne est en cours, vous la perdez par forfait ;</li>
            <li>vos parties déjà jouées restent dans l’historique de vos adversaires, sous le nom « Ancien joueur ».</li>
          </ul>
          {byUsername ? (
            <div className="field">
              <label htmlFor="delete-account-username">Recopiez votre pseudo : {user?.username}</label>
              <input id="delete-account-username" value={password} autoComplete="off"
                onChange={e => setPassword(e.target.value)} />
            </div>
          ) : (
          <div className="field">
            <label htmlFor="delete-account-password">Mot de passe actuel</label>
            <div style={{ position: 'relative' }}>
              <input id="delete-account-password" type={showPassword ? 'text' : 'password'} value={password}
                autoComplete="current-password" placeholder="••••••••"
                onChange={e => setPassword(e.target.value)}
                style={{ paddingRight: 48, width: '100%' }} />
              <EyeToggle shown={showPassword} onToggle={() => setShowPassword(s => !s)} />
            </div>
          </div>
          )}
          <label style={{ display: 'flex', gap: 10, alignItems: 'center', minHeight: 44, marginBottom: 12, cursor: 'pointer' }}>
            <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}
              style={{ width: 22, height: 22, flex: '0 0 auto' }} />
            <span>Je comprends que cette suppression est définitive.</span>
          </label>

          {error && <p className="form-error">{error}</p>}

          <button type="submit" className="btn btn--wine btn--full" disabled={loading || !password || !confirmed}>
            {loading ? '…' : 'Supprimer définitivement mon compte'}
          </button>
        </form>
      )}
    </div>
  );
}

// Emails des tournois (#345), activés par défaut et désactivables ici (lien
// présent dans chaque email) : annonce de chaque nouveau tournoi, rappel une
// heure avant ceux auxquels on est inscrit.
type TournamentPreference = 'tournamentAnnouncements' | 'tournamentEmails';

const TOURNAMENT_PREFERENCES: { key: TournamentPreference; label: string; hint: string }[] = [
  {
    key: 'tournamentAnnouncements',
    label: 'M’annoncer par email chaque nouveau tournoi',
    hint: 'Un email dès qu’un tournoi est publié, avec sa date et un lien pour s’inscrire.',
  },
  {
    key: 'tournamentEmails',
    label: 'Me rappeler mes tournois une heure avant',
    hint: 'Seulement pour les tournois auxquels je suis inscrit.',
  },
];

// Chat en partie en ligne (#360) : activé par défaut. Désactivé, on n'envoie ni
// ne reçoit plus de message ; l'adversaire en est prévenu s'il écrit.
function ChatSection() {
  const { token, user } = useAuthStore();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  if (!user || !token || user.chatEnabled === undefined) return null;

  const toggle = async (value: boolean) => {
    setSaving(true); setError('');
    const { ok, data } = await usersApi.setPreferences({ chatEnabled: value }, token);
    setSaving(false);
    if (!ok) { setError(data.error ?? 'Enregistrement impossible.'); return; }
    useAuthStore.setState(s => ({ user: s.user ? { ...s.user, chatEnabled: data.chatEnabled } : s.user }));
  };

  return (
    <div className="panel" style={{ marginBottom: 30, maxWidth: 460 }}>
      <h3 style={{ fontFamily: 'var(--serif)', fontSize: 22, margin: '0 0 12px' }}>💬 Chat en partie</h3>
      <label style={{ display: 'flex', gap: 12, alignItems: 'flex-start', cursor: 'pointer' }}>
        <input type="checkbox" checked={user.chatEnabled !== false} disabled={saving}
          onChange={e => toggle(e.target.checked)}
          style={{ marginTop: 3, width: 20, height: 20, flex: '0 0 auto' }} />
        <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <b>Discuter avec mes adversaires</b>
          <span style={{ fontSize: 'var(--fs-small)', color: 'var(--cream-2)' }}>
            Pendant une partie en ligne. Les messages sont filtrés et conservés 30 jours.
          </span>
        </span>
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}

function TournamentEmailsSection() {
  const { token, user } = useAuthStore();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  if (!user || !token || user.tournamentEmails === undefined) return null;

  const toggle = async (key: TournamentPreference, value: boolean) => {
    setSaving(true); setError('');
    const { ok, data } = await usersApi.setPreferences({ [key]: value }, token);
    setSaving(false);
    if (!ok) { setError(data.error ?? 'Enregistrement impossible.'); return; }
    useAuthStore.setState(s => ({
      user: s.user ? { ...s.user, tournamentEmails: data.tournamentEmails, tournamentAnnouncements: data.tournamentAnnouncements } : s.user,
    }));
  };

  return (
    <div className="panel" style={{ marginBottom: 30, maxWidth: 460 }}>
      <h3 style={{ fontFamily: 'var(--serif)', fontSize: 22, margin: '0 0 12px' }}>🏆 Tournois</h3>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {TOURNAMENT_PREFERENCES.map(p => (
          <label key={p.key} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', cursor: 'pointer' }}>
            <input type="checkbox" checked={user[p.key] !== false} disabled={saving}
              onChange={e => toggle(p.key, e.target.checked)}
              style={{ marginTop: 3, width: 20, height: 20, flex: '0 0 auto' }} />
            <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <b>{p.label}</b>
              <span style={{ fontSize: 'var(--fs-small)', color: 'var(--cream-2)' }}>{p.hint}</span>
            </span>
          </label>
        ))}
      </div>
      <p className="note" style={{ margin: '14px 0 0' }}>Chaque email contient un lien pour les désactiver.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}
