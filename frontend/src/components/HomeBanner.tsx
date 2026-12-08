import { useEffect, useState } from 'react';
import { siteApi, usersApi, type BannerEvent, type BannerText, type PublicBanner } from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import { displayInviteUrl } from '@/invitation';
import { playerFoot, VISITOR_FOOT } from './bannerFoot';
import { trackingRefused } from '@/analytics/trackVisit';

// Encart « Faites vivre la Chouine » de la page d'accueil (#364). Le texte vient
// du serveur (modifiable dans l'administration) ; les boutons sont fixes : lien
// d'invitation personnel pour un joueur connecté, adresse du site pour un
// visiteur. Fermé, il reste masqué jusqu'au prochain changement de texte.

const CLOSED_KEY = 'chouine.banner.closed';

export interface BannerLink { label: string; url: string; foot: string }

/** Présentation seule : servie à l'accueil et à l'aperçu de l'administration. */
export function BannerView({ text, link, onShare, onCopy, onClose, canShare, feedback }: {
  text: BannerText;
  link: BannerLink | null;
  onShare?: () => void;
  onCopy?: () => void;
  onClose?: () => void;
  canShare: boolean;
  feedback?: string;
}) {
  return (
    <aside className="home-banner" aria-labelledby="home-banner-title">
      {onClose && (
        <button type="button" className="home-banner__close" aria-label="Masquer l’encart" onClick={onClose}>✕</button>
      )}
      <div className="home-banner__text">
        {text.eyebrow && <span className="home-banner__eyebrow">{text.eyebrow}</span>}
        <h2 id="home-banner-title" className="home-banner__headline">{text.headline}</h2>
        {text.body && <p className="home-banner__body">{text.body}</p>}
      </div>
      {link && (
        <div className="home-banner__share">
          <span className="home-banner__note">{link.label}</span>
          <code className="home-banner__link">{displayInviteUrl(link.url)}</code>
          <div className="home-banner__buttons">
            {canShare && <button type="button" className="btn btn--gold btn--tap" onClick={onShare}>Partager</button>}
            <button type="button" className={`btn ${canShare ? 'btn--ghost' : 'btn--gold'} btn--tap`} onClick={onCopy}>Copier le lien</button>
          </div>
          <div role="status" className="home-banner__note">{feedback || link.foot}</div>
        </div>
      )}
    </aside>
  );
}

export function HomeBanner() {
  const token = useAuthStore(s => s.token);
  const [banner, setBanner] = useState<PublicBanner | null>(null);
  const [closed, setClosed] = useState(true);
  const [link, setLink] = useState<BannerLink | null>(null);
  const [canShare, setCanShare] = useState(false);
  const [feedback, setFeedback] = useState('');

  useEffect(() => {
    let active = true;
    setCanShare(typeof navigator.share === 'function');
    siteApi.banner().then(({ ok, data }) => {
      if (!active || !ok || !data.enabled) return;
      setBanner(data);
      let stored: string | null = null;
      try { stored = localStorage.getItem(CLOSED_KEY); } catch { /* stockage indisponible */ }
      setClosed(stored === String(data.version));
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    if (!token) {
      setLink({ label: 'L’adresse du site', url: window.location.origin, foot: VISITOR_FOOT });
      return;
    }
    usersApi.invitation(token).then(({ ok, data }) => {
      if (!active) return;
      setLink(ok
        ? { label: 'Votre lien d’invitation', url: data.url, foot: playerFoot(data.invitedCount) }
        : { label: 'L’adresse du site', url: window.location.origin, foot: '' });
    });
    return () => { active = false; };
  }, [token]);

  if (!banner || !banner.enabled || closed) return null;
  // Clics comptés sans rien qui identifie la personne ; pas du tout si elle refuse la mesure.
  const count = (kind: BannerEvent) => {
    if (!trackingRefused()) siteApi.event(kind, banner.version).catch(() => {});
  };

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setFeedback('Lien copié.');
    } catch {
      setFeedback(`Copie impossible : recopiez ${displayInviteUrl(link.url)}`);
    }
    count('copy');
  };
  const share = async () => {
    if (!link) return;
    try {
      await navigator.share({ title: 'La Chouine', text: 'Viens jouer à la Chouine avec moi !', url: link.url });
      count('share');
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) setFeedback('Partage impossible : copiez le lien.');
    }
  };
  const close = () => {
    try { localStorage.setItem(CLOSED_KEY, String(banner.version)); } catch { /* stockage indisponible */ }
    setClosed(true);
    count('close');
  };

  return (
    <div className="wrap" style={{ paddingBottom: 30 }}>
      <BannerView text={banner} link={link} canShare={canShare} feedback={feedback}
        onShare={share} onCopy={copy} onClose={close} />
    </div>
  );
}
