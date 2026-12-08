import { useCallback, useEffect, useState } from 'react';
import {
  adminApi,
  type ActiveSanction, type AdminReportDetail, type AdminReportItem, type PlayerRecord, type ReportDecision, type SanctionDuration,
} from '@/api/client';
import { StatTile } from './charts';
import { REPORT_REASONS } from '@/components/game/reportReasons';

// Signalements et sanctions (#360) : file des signalements, fiche d'analyse
// (partie, conversation complète, comportement du joueur), décision.

const MUTED = 'rgba(244, 235, 214, 0.65)';
const REASON = Object.fromEntries(REPORT_REASONS) as Record<string, string>;
const DECISIONS: Record<ReportDecision, string> = {
  warning: 'Avertissement', mute: 'Chat coupé', suspend: 'Compte suspendu', dismiss: 'Classé sans suite',
};
const KINDS = { warning: 'Avertissement', mute: 'Chat coupé', suspend: 'Suspension' } as const;
const REFUSED = { insult: 'terme interdit', link: 'lien', contact: 'coordonnées' } as const;
const ENDS = { normal: 'score atteint', abandon: 'abandon', timeout: 'temps écoulé' } as const;
const DURATIONS: [SanctionDuration, string][] = [['24h', '24 heures'], ['7d', '7 jours'], ['30d', '30 jours'], ['permanent', 'Définitif']];
const DEFAULT_MESSAGE: Record<string, string> = {
  insultes: 'Propos insultants dans le chat.',
  harcelement: 'Messages de harcèlement ou de menace.',
  triche: 'Comportement anti-jeu.',
  abandon: 'Abandons ou temps volontairement écoulé.',
  autre: '',
};

const dateTime = (iso: string) => new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
const time = (iso: string) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
function ago(iso: string): string {
  const h = (Date.now() - new Date(iso).getTime()) / 3600e3;
  if (h < 1) return 'à l’instant';
  if (h < 24) return `il y a ${Math.floor(h)} h`;
  return new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

/** Comportement en ligne et sanctions d'un joueur ; réutilisé par la fiche joueur. */
export function ModerationRecord({ record, token, onChange }: { record: PlayerRecord; token: string; onChange: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const pct = record.onlineGames ? ` · ${Math.round((record.abandons / record.onlineGames) * 100)} %` : '';
  const revoke = async (id: string) => {
    if (!window.confirm('Lever cette sanction ?')) return;
    const { ok, data } = await adminApi.revokeSanction(id, token);
    if (!ok) { setError(data.error ?? 'Impossible de lever la sanction.'); return; }
    setError(null);
    onChange();
  };
  return (
    <div className="admin-moderation">
      <div className="admin-grid admin-grid--tiles" style={{ marginTop: 0 }}>
        <StatTile label="Parties en ligne" value={record.onlineGames} />
        <StatTile label="Abandons" value={`${record.abandons}${pct}`} />
        <StatTile label="Temps écoulé" value={record.timeouts} />
        <StatTile label="Messages refusés" value={record.refusedMessages} hint={`sur ${record.chatMessages} envoyés`} />
        <StatTile label="Signalements reçus" value={record.reportsReceived} />
      </div>
      {record.sanctions.length > 0 && (
        <ul className="admin-sanctions">
          {record.sanctions.map(s => (
            <li key={s.id}>
              <b>{KINDS[s.kind]}</b>
              {s.kind !== 'warning' && <> {s.endsAt ? `jusqu’au ${dateTime(s.endsAt)}` : 'définitive'}</>}
              <span style={{ color: MUTED }}> · le {dateTime(s.createdAt)}</span>
              {s.revokedAt && <span style={{ color: MUTED }}> · levée le {dateTime(s.revokedAt)}</span>}
              {s.message && <span style={{ color: MUTED }}> · « {s.message} »</span>}
              {s.active && (
                <button type="button" className="btn btn--sm btn--ghost" style={{ marginLeft: 8 }} onClick={() => revoke(s.id)}>
                  Lever
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}

function Decision({ report, token, onDone }: { report: AdminReportDetail; token: string; onDone: () => void }) {
  const [duration, setDuration] = useState<SanctionDuration>('7d');
  const [message, setMessage] = useState(DEFAULT_MESSAGE[report.reason] ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const last = report.record.sanctions[0];

  const decide = async (action: ReportDecision) => {
    setBusy(true); setError(null);
    const timed = action === 'mute' || action === 'suspend';
    const { ok, data } = await adminApi.decide(report.id, {
      action, ...(timed ? { duration } : {}), ...(action !== 'dismiss' ? { message } : {}),
    }, token);
    setBusy(false);
    if (!ok) { setError(data.error ?? 'Décision impossible.'); return; }
    onDone();
  };

  return (
    <form className="admin-decision" onSubmit={e => e.preventDefault()}>
      <h3 className="admin-chart-title">Décision</h3>
      <p style={{ fontSize: 14, color: MUTED, margin: 0 }}>
        {last ? `Antécédent : ${KINDS[last.kind].toLowerCase()} le ${dateTime(last.createdAt)}.` : 'Aucun antécédent.'}
      </p>
      <div className="field">
        <label htmlFor="report-duration">Durée (chat coupé, suspension)</label>
        <select id="report-duration" value={duration} onChange={e => setDuration(e.target.value as SanctionDuration)}>
          {DURATIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="report-message">Message au joueur</label>
        <textarea id="report-message" rows={2} maxLength={500} value={message} onChange={e => setMessage(e.target.value)} />
      </div>
      <button type="button" className="btn btn--sm btn--gold" disabled={busy} onClick={() => decide('warning')}>Avertir</button>
      <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => decide('mute')}>Couper le chat</button>
      <button type="button" className="btn btn--sm btn--wine" disabled={busy} onClick={() => decide('suspend')}>Suspendre le compte</button>
      <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => decide('dismiss')}>Classer sans suite</button>
      {error && <p className="form-error" role="alert">{error}</p>}
    </form>
  );
}

function ReportSheet({ id, token, onDone }: { id: string; token: string; onDone: () => void }) {
  const [data, setData] = useState<AdminReportDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    adminApi.report(id, token).then(({ ok, data: body }) => {
      if (!active) return;
      if (ok) { setData(body); setError(null); } else setError(body.error ?? 'Chargement impossible.');
    });
    return () => { active = false; };
  }, [id, token, reload]);

  const shown = data?.id === id ? data : null;
  if (error) return <p className="form-error" role="alert">{error}</p>;
  if (!shown) return <p>Chargement…</p>;
  const r = shown;
  const g = r.game;
  const refresh = () => setReload(n => n + 1);

  return (
    <div className="admin-report" aria-live="polite">
      <div>
        <h3 className="admin-chart-title" style={{ marginBottom: 4 }}>
          {r.reported.username}, signalé par {r.reporter?.username ?? 'un ancien joueur'} : {REASON[r.reason]?.toLowerCase()}
        </h3>
        <p style={{ fontSize: 14, color: MUTED, margin: 0 }}>
          {g
            ? <>Partie {g.tournament ? 'de tournoi' : g.rated ? 'classée' : 'amicale'}, {g.variant === 'mondoubleau' ? 'Mondoubleau' : 'Classique'}
              {' '}· {dateTime(g.startedAt)} · terminée par {ENDS[g.endReason ?? 'normal']}
              {' '}({g.players.map(p => `${p.username} ${p.score ?? '—'}`).join(', ')})</>
            : 'Partie en cours au moment du signalement (pas encore enregistrée).'}
          {' '}· signalé le {dateTime(r.createdAt)}
          {r.status === 'closed' && r.decision && <> · <b>{DECISIONS[r.decision]}</b>{r.decidedBy ? ` par ${r.decidedBy}` : ''}</>}
        </p>
        {r.comment && <p style={{ margin: '8px 0 0' }}>« {r.comment} »</p>}
      </div>

      <ModerationRecord record={r.record} token={token} onChange={refresh} />

      <div className="admin-report-body">
        <div>
          <h3 className="admin-chart-title">Conversation de la partie</h3>
          {r.messages.length === 0 && <p style={{ fontSize: 14, color: MUTED }}>Aucun message (ou déjà effacé).</p>}
          <div className="admin-chat">
            {r.messages.map(m => (
              <p key={m.id}>
                <span style={{ color: MUTED }}>{time(m.at)}</span>{' '}
                <b>{m.username}</b>{' '}
                {m.refused
                  ? <><s>{m.text}</s> <span className="admin-refused">refusé : {REFUSED[m.refused]}</span></>
                  : m.text}
              </p>
            ))}
          </div>
          {r.otherReports.length > 0 && (
            <>
              <h4 className="admin-chart-title" style={{ fontSize: 17, marginTop: 12 }}>Autres signalements de {r.reported.username}</h4>
              <ul className="admin-sanctions">
                {r.otherReports.map(o => (
                  <li key={o.id}>
                    {dateTime(o.createdAt)} · {REASON[o.reason]} · par {o.reporter ?? 'un ancien joueur'} ·{' '}
                    {o.status === 'open' ? 'ouvert' : DECISIONS[o.decision ?? 'dismiss'].toLowerCase()}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
        {r.status === 'open' && <Decision report={r} token={token} onDone={() => { refresh(); onDone(); }} />}
      </div>
    </div>
  );
}

/** Toutes les sanctions en cours (#363), levables. */
function ActiveSanctions({ token, onChange }: { token: string; onChange: () => void }) {
  const [list, setList] = useState<ActiveSanction[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    adminApi.sanctions(token).then(({ ok, data }) => {
      if (!active) return;
      if (ok) { setList(data.sanctions); setError(null); } else setError(data.error ?? 'Chargement impossible.');
    });
    return () => { active = false; };
  }, [token, reload]);
  const revoke = async (s: ActiveSanction) => {
    if (!window.confirm(`Lever la sanction de ${s.user.username} ?`)) return;
    const { ok, data } = await adminApi.revokeSanction(s.id, token);
    if (!ok) { setError(data.error ?? 'Impossible de lever la sanction.'); return; }
    setReload(n => n + 1);
    onChange();
  };
  if (error) return <p className="form-error" role="alert">{error}</p>;
  if (!list) return <p>Chargement…</p>;
  if (!list.length) return <p style={{ fontSize: 14, color: MUTED }}>Aucune sanction en cours.</p>;
  return (
    <div style={{ overflowX: 'auto', marginTop: 12 }}>
      <table className="admin-table">
        <thead><tr><th>Joueur</th><th>Sanction</th><th>Jusqu’au</th><th>Depuis</th><th>Message</th><th></th></tr></thead>
        <tbody>
          {list.map(s => (
            <tr key={s.id}>
              <td><b>{s.user.username}</b></td>
              <td>{KINDS[s.kind]}</td>
              <td style={{ whiteSpace: 'nowrap' }}>{s.endsAt ? dateTime(s.endsAt) : 'Définitive'}</td>
              <td style={{ whiteSpace: 'nowrap' }}>{dateTime(s.createdAt)}</td>
              <td>{s.message ?? '—'}</td>
              <td><button type="button" className="btn btn--sm btn--ghost" onClick={() => revoke(s)}>Lever</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ReportsAdmin({ token, onChange }: { token: string; onChange?: () => void }) {
  // Vue : signalements ouverts, traités, ou sanctions en cours (#363).
  const [status, setStatus] = useState<'open' | 'closed' | 'sanctions'>('open');
  const [list, setList] = useState<AdminReportItem[]>([]);
  const [counts, setCounts] = useState({ open: 0, closed: 0 });
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    adminApi.reports(status === 'closed' ? 'closed' : 'open', token).then(({ ok, data }) => {
      if (!active) return;
      if (!ok) { setError(data.error ?? 'Chargement impossible.'); return; }
      setError(null);
      if (status !== 'sanctions') setList(data.reports);
      setCounts(data.counts);
    });
    return () => { active = false; };
  }, [status, token, reload]);

  const onDone = useCallback(() => { setReload(n => n + 1); onChange?.(); }, [onChange]);

  return (
    <section className="panel" style={{ marginTop: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
        <h2 className="admin-chart-title">Signalements</h2>
        <div style={{ display: 'flex', gap: 8 }} role="group" aria-label="Signalements affichés">
          <button type="button" className={`btn btn--sm ${status === 'open' ? 'btn--gold' : 'btn--ghost'}`}
            aria-pressed={status === 'open'} onClick={() => { setStatus('open'); setSelected(null); }}>
            Ouverts ({counts.open})
          </button>
          <button type="button" className={`btn btn--sm ${status === 'closed' ? 'btn--gold' : 'btn--ghost'}`}
            aria-pressed={status === 'closed'} onClick={() => { setStatus('closed'); setSelected(null); }}>
            Traités ({counts.closed})
          </button>
          <button type="button" className={`btn btn--sm ${status === 'sanctions' ? 'btn--gold' : 'btn--ghost'}`}
            aria-pressed={status === 'sanctions'} onClick={() => { setStatus('sanctions'); setSelected(null); }}>
            Sanctions en cours
          </button>
        </div>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {status === 'sanctions' && <ActiveSanctions token={token} onChange={onDone} />}
      {status !== 'sanctions' && list.length === 0 && !error && (
        <p style={{ fontSize: 14, color: MUTED }}>{status === 'open' ? 'Aucun signalement à traiter.' : 'Aucun signalement traité.'}</p>
      )}
      {status !== 'sanctions' && list.length > 0 && (
        <div className="admin-reports">
          <nav aria-label={status === 'open' ? 'Signalements ouverts' : 'Signalements traités'} className="admin-report-list">
            {list.map(r => (
              <button key={r.id} type="button" aria-current={selected === r.id}
                className={selected === r.id ? 'is-current' : ''} onClick={() => setSelected(r.id)}>
                <b>{r.reported.username}</b>
                <span>
                  {REASON[r.reason]} · par {r.reporter?.username ?? 'un ancien joueur'} · {ago(r.createdAt)}
                  {r.decision && <> · {DECISIONS[r.decision].toLowerCase()}</>}
                </span>
              </button>
            ))}
          </nav>
          {selected
            ? <ReportSheet id={selected} token={token} onDone={onDone} />
            : <p style={{ fontSize: 14, color: MUTED }}>Choisissez un signalement pour l’analyser.</p>}
        </div>
      )}
    </section>
  );
}
