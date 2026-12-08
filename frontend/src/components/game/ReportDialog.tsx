import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ReportReason } from '@/api/client';
import { REPORT_REASONS } from './reportReasons';
import styles from './ReportDialog.module.scss';

// Signalement de l'adversaire (#360). Le serveur sait qui est l'adversaire et
// de quelle partie il s'agit : on n'envoie que le motif et les précisions.

export function ReportDialog({ opponent, onSubmit, onCancel }: {
  opponent: string | null;
  // Renvoie un message d'erreur, ou null si le signalement est enregistré.
  onSubmit: (reason: ReportReason, comment: string, hide: boolean) => Promise<string | null>;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState<ReportReason>('insultes');
  const [comment, setComment] = useState('');
  const [hide, setHide] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    firstRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSending(true); setError(null);
    const err = await onSubmit(reason, comment, hide);
    setSending(false);
    if (err) setError(err);
  };
  const who = opponent ?? 'votre adversaire';

  return (
    <div className={styles.overlay}>
      <form className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="report-title" onSubmit={submit}>
        <h2 id="report-title" className={styles.title}>Signaler {who}</h2>
        <p className={styles.lead}>
          L’administrateur recevra votre signalement avec les messages et le déroulé de cette partie.
        </p>
        <fieldset className={styles.reasons}>
          <legend className={styles.legend}>Motif</legend>
          {REPORT_REASONS.map(([id, label], i) => (
            <label key={id} className={styles.reason}>
              <input ref={i === 0 ? firstRef : undefined} type="radio" name="report-reason" value={id}
                checked={reason === id} onChange={() => setReason(id)} />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
        <label htmlFor="report-comment" className={styles.legend}>Précisions (facultatif)</label>
        <textarea id="report-comment" className={styles.comment} rows={3} maxLength={500}
          placeholder="Ce qui s’est passé, en quelques mots" value={comment} onChange={e => setComment(e.target.value)} />
        <label className={styles.reason}>
          <input type="checkbox" checked={hide} onChange={e => setHide(e.target.checked)} />
          <span>Masquer aussi ses messages</span>
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className={styles.actions}>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel}>Annuler</button>
          <button type="submit" className="btn btn--wine btn--sm" disabled={sending}>
            {sending ? 'Envoi…' : 'Envoyer'}
          </button>
        </div>
        <p className={styles.small}>Un signalement abusif peut lui-même être sanctionné.</p>
      </form>
    </div>
  );
}
