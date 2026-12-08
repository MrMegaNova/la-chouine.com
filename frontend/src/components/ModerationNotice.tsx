import { useState } from 'react';
import { usersApi, type SanctionNotice } from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import styles from './ModerationNotice.module.scss';

// Décision de modération (#360) : avertissement, chat coupé ou suspension du jeu
// en ligne. Montrée une fois, jusqu'à « J'ai compris » ; hors de la table de
// jeu, pour ne pas couper une partie.

const TITLES: Record<SanctionNotice['kind'], string> = {
  warning: 'Avertissement',
  mute: 'Votre chat est coupé',
  suspend: 'Jeu en ligne suspendu',
};

function until(endsAt: string | null): string {
  if (!endsAt) return 'définitivement';
  const d = new Date(endsAt);
  return `jusqu’au ${d.toLocaleDateString('fr-FR')} à ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
}

function explain(n: SanctionNotice): string {
  if (n.kind === 'warning') {
    return 'L’administrateur a examiné un signalement vous concernant. En cas de récidive, votre chat pourra être coupé ou votre compte suspendu du jeu en ligne.';
  }
  if (n.kind === 'mute') return `Vous ne pouvez plus écrire dans le chat des parties ${until(n.endsAt)}. Vous pouvez continuer à jouer.`;
  return `Vous ne pouvez plus jouer en ligne ${until(n.endsAt)}. Les parties contre l’ordinateur restent ouvertes.`;
}

export function ModerationNotice() {
  const token = useAuthStore(s => s.token);
  const notice = useAuthStore(s => s.user?.moderation?.notices[0] ?? null);
  const [busy, setBusy] = useState(false);
  if (!token || !notice) return null;

  const acknowledge = async () => {
    setBusy(true);
    await usersApi.sanctionSeen(notice.id, token);
    await useAuthStore.getState().refreshUser();
    setBusy(false);
  };

  return (
    <div className={styles.overlay}>
      <div className={styles.card} role="alertdialog" aria-modal="true" aria-labelledby="moderation-title" aria-describedby="moderation-text">
        <h2 id="moderation-title" className={styles.title}>{TITLES[notice.kind]}</h2>
        <p id="moderation-text" className={styles.text}>{explain(notice)}</p>
        {notice.message && (
          <blockquote className={styles.quote}>
            <span className={styles.label}>Message de l’administrateur</span>
            {notice.message}
          </blockquote>
        )}
        <p className={styles.small}>Restez courtois : la Chouine se joue dans la bonne humeur.</p>
        <button type="button" className="btn btn--gold" onClick={acknowledge} disabled={busy} autoFocus>
          J’ai compris
        </button>
      </div>
    </div>
  );
}
