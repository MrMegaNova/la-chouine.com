import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { ReportReason } from '@/api/client';
import { ReportDialog } from './ReportDialog';
import type { ChatMessage } from '@/store/onlineStore';
import { CHAT_MAX } from '@/store/onlineStore';
import styles from './ChatPanel.module.scss';

// Chat de la partie en ligne (#360). Le serveur filtre chaque message et le
// renvoie aux deux joueurs : le panneau n'affiche que ce que le serveur a
// accepté, et ses refus (terme interdit, lien, anti-flood…). Même placement que
// l'aide-mémoire : colonne à côté du tapis sur ordinateur, feuille montant du
// bas sur mobile.

export const QUICK_REPLIES = ['Bonne partie !', 'Bien joué !', 'Merci', 'Une revanche ?'];

export function ChatPanel({ messages, notice, opponent, onSend, onClose, onReport }: {
  messages: ChatMessage[];
  notice: string | null;
  opponent: string | null;
  onSend: (text: string) => void;
  onClose: () => void;
  // Signalement (#360) : renvoie un message d'erreur, ou null si enregistré.
  onReport?: (reason: ReportReason, comment: string) => Promise<string | null>;
}) {
  const [draft, setDraft] = useState('');
  // Masquer l'adversaire pour la partie : choix local, rien n'est envoyé.
  const [muted, setMuted] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [reporting, setReporting] = useState(false);
  const [reported, setReported] = useState(false);
  // Échap ferme la fenêtre de signalement, pas le panneau.
  const reportingRef = useRef(false);
  reportingRef.current = reporting;
  const cancelReport = useCallback(() => setReporting(false), []);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !reportingRef.current) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const shown = muted ? messages.filter(m => m.mine) : messages;
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [shown.length, notice, reported]);

  const submitReport = async (reason: ReportReason, comment: string, hide: boolean) => {
    if (!onReport) return null;
    const err = await onReport(reason, comment);
    if (err) return err;
    if (hide) setMuted(true);
    setReported(true);
    setReporting(false);
    return null;
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    onSend(draft);
    setDraft('');
  };
  const who = opponent ?? 'votre adversaire';

  return (
    <>
      <div className={styles.backdrop} onClick={onClose} aria-hidden="true" />
      <aside id="chat-panel" className={styles.panel} aria-labelledby="chat-panel-title">
        <div className={styles.head}>
          <h2 id="chat-panel-title" className={styles.title}>Chat</h2>
          <button type="button" className="btn btn--ghost btn--sm" aria-pressed={muted}
            onClick={() => setMuted(m => !m)}>
            {muted ? 'Afficher' : 'Masquer'}
          </button>
          {onReport && (
            <button type="button" className={`btn btn--ghost btn--sm ${styles.report}`}
              disabled={reported} onClick={() => setReporting(true)}>
              {reported ? 'Signalé' : 'Signaler'}
            </button>
          )}
          <button type="button" className="btn btn--ghost btn--sm"
            onClick={onClose} aria-label="Fermer le chat">✕</button>
        </div>

        <div ref={listRef} className={styles.list} aria-live="polite">
          <p className={styles.hint}>Restez courtois : les messages sont filtrés et peuvent être signalés.</p>
          {shown.map(m => (
            <div key={m.id} className={m.mine ? styles.mine : styles.theirs}>
              <span className={styles.srOnly}>{m.mine ? 'Vous : ' : `${who} : `}</span>{m.text}
            </div>
          ))}
          {muted && <p className={styles.hint}>Messages de {who} masqués pour cette partie.</p>}
          {notice && <p role="status" className={styles.notice}>{notice}</p>}
          {reported && (
            <p role="status" className={styles.hint}>
              Merci : votre signalement a été transmis à l’administrateur.
            </p>
          )}
        </div>

        <div className={styles.quick}>
          {QUICK_REPLIES.map(q => (
            <button key={q} type="button" className={styles.chip} onClick={() => onSend(q)}>{q}</button>
          ))}
        </div>
        <form className={styles.form} onSubmit={submit}>
          <label htmlFor="chat-input" className={styles.srOnly}>Votre message</label>
          <input
            id="chat-input"
            ref={inputRef}
            className={styles.input}
            value={draft}
            maxLength={CHAT_MAX}
            autoComplete="off"
            placeholder={`Votre message (${CHAT_MAX} caractères max)`}
            onChange={e => setDraft(e.target.value)}
          />
          <button type="submit" className="btn btn--gold btn--sm" disabled={!draft.trim()}>Envoyer</button>
        </form>
      </aside>
      {reporting && onReport && (
        <ReportDialog opponent={opponent} onSubmit={submitReport} onCancel={cancelReport} />
      )}
    </>
  );
}
