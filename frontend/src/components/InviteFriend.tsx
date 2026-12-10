import { useEffect, useRef, useState } from 'react';
import { usersApi } from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import { displayInviteUrl } from '@/invitation';

const DEFAULT_INTRO = 'Envoyez ce lien à une personne sans compte. Une fois son email vérifié, vous deviendrez '
  + 'amis et vous recevrez le badge Ambassadeur.';

const SHARE_TEXT = 'Viens jouer à la Chouine avec moi !';

// Lien d'invitation personnel du joueur connecté, chargé une fois.
function useInvitation() {
  const token = useAuthStore(s => s.token);
  const [invitation, setInvitation] = useState<{ url: string; invitedCount: number } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!token) return;
    let active = true;
    usersApi.invitation(token).then(({ ok, data }) => {
      if (!active) return;
      if (ok) setInvitation(data);
      else setFailed(true);
    });
    return () => { active = false; };
  }, [token]);
  return { invitation, failed };
}

// Lien d'invitation personnel (#295) : à copier, ou à partager si l'appareil le permet.
// Titre et texte d'introduction adaptables : l'écran d'attente de la recherche
// d'adversaire le propose aussi quand personne n'est trouvé (#354).
export function InviteFriend({ title = 'Inviter un ami', intro = DEFAULT_INTRO, style }: {
  title?: string;
  intro?: string;
  style?: React.CSSProperties;
} = {}) {
  const { invitation, failed } = useInvitation();
  const [canShare, setCanShare] = useState(false);
  const [feedback, setFeedback] = useState('');
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setCanShare(typeof navigator.share === 'function');
  }, []);

  const copy = async () => {
    if (!invitation) return;
    try {
      await navigator.clipboard.writeText(invitation.url);
      setFeedback('Lien copié.');
    } catch {
      input.current?.select();
      setFeedback('Copie impossible : copiez le lien sélectionné.');
    }
  };

  const share = async () => {
    if (!invitation) return;
    try {
      await navigator.share({
        title: 'La Chouine',
        text: SHARE_TEXT,
        url: invitation.url,
      });
    } catch (err) {
      // Partage annulé par la personne : rien à signaler.
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setFeedback('Partage impossible : copiez le lien.');
      }
    }
  };

  const count = invitation?.invitedCount ?? 0;

  return (
    <section className="panel" style={{ marginBottom: 16, ...style }} aria-labelledby="invite-friend-title">
      <h3 id="invite-friend-title" style={{ fontFamily: 'var(--serif)', fontSize: 24, marginBottom: 4 }}>
        {title}
      </h3>
      <p style={{ fontSize: 16, marginBottom: 12 }}>{intro}</p>

      {failed && <p className="form-error" role="alert" style={{ fontSize: 16 }}>Impossible d'obtenir votre lien pour le moment.</p>}

      {invitation && (
        <>
          <div className="field">
            <label htmlFor="invite-link">Votre lien</label>
            <input
              id="invite-link"
              ref={input}
              readOnly
              value={displayInviteUrl(invitation.url)}
              onFocus={e => e.target.select()}
              style={{ fontSize: 18, minHeight: 44 }}
            />
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button className="btn btn--gold btn--tap" onClick={copy}>Copier le lien</button>
            {canShare && <button className="btn btn--ghost btn--tap" onClick={share}>Partager</button>}
          </div>
        </>
      )}

      <div role="status">
        {feedback && <p className="form-ok" style={{ fontSize: 14, marginTop: 8 }}>{feedback}</p>}
      </div>

      {count > 0 && (
        <p style={{ fontSize: 14, marginTop: 8, opacity: 0.8 }}>
          {count === 1 ? '1 ami invité inscrit' : `${count} amis invités inscrits`}
        </p>
      )}
    </section>
  );
}

const shareIcon = (
  <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7" /><path d="M16 6l-4-4-4 4" /><path d="M12 2v13" />
  </svg>
);

// Invitation en un bouton (#367) : ouvre le partage du téléphone ; sans partage
// (ordinateur), copie le lien. Si la copie échoue, le lien est affiché.
export function InviteButton({ style }: { style?: React.CSSProperties } = {}) {
  const { invitation, failed } = useInvitation();
  const [feedback, setFeedback] = useState('');

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setFeedback('Lien copié : envoyez-le à qui vous voulez.');
    } catch {
      setFeedback(`Copiez ce lien : ${displayInviteUrl(url)}`);
    }
  };

  const invite = async () => {
    if (!invitation) return;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: 'La Chouine', text: SHARE_TEXT, url: invitation.url });
      } catch (err) {
        // Partage annulé : rien à signaler ; impossible : on copie à la place.
        if (!(err instanceof DOMException && err.name === 'AbortError')) await copy(invitation.url);
      }
      return;
    }
    await copy(invitation.url);
  };

  return (
    <div style={style}>
      <button
        className="btn btn--ghost btn--full btn--tap"
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
        onClick={invite}
        disabled={!invitation}
      >
        {shareIcon}Inviter quelqu’un
      </button>
      <div role="status">
        {failed && <p className="form-error" style={{ fontSize: 14, marginTop: 8 }}>Impossible d'obtenir votre lien pour le moment.</p>}
        {feedback && <p className="form-ok" style={{ fontSize: 14, marginTop: 8, overflowWrap: 'anywhere' }}>{feedback}</p>}
      </div>
    </div>
  );
}
