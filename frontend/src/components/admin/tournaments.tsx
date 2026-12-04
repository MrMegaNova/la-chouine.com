import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { tournamentsApi, type Tournament, type TournamentInput } from '@/api/client';
import { PHASE_LABELS, VARIANT_LABELS, formatWhen, fromLocalInput, toLocalInput } from '@/tournaments/format';

// Gestion des tournois depuis le tableau de bord (#345) : création, modification
// (avant le début), annulation.

const MUTED = 'rgba(244, 235, 214, 0.65)';
const EMPTY = { title: '', variant: 'classic' as const, startsAt: '', durationMin: 90, weekly: true };

type Form = { title: string; variant: TournamentInput['variant']; startsAt: string; durationMin: number; weekly: boolean };

export function TournamentsAdmin({ token }: { token: string }) {
  const [list, setList] = useState<Tournament[] | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { ok, data } = await tournamentsApi.adminList(token);
    if (ok) setList(data.tournaments); else setError(data.error ?? 'Chargement impossible.');
  }, [token]);
  useEffect(() => { load(); }, [load]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const startsAt = fromLocalInput(form.startsAt);
    if (!startsAt) { setError('Indiquez la date et l’heure de début.'); return; }
    const input: TournamentInput = { ...form, startsAt, durationMin: Number(form.durationMin) };
    setBusy(true); setError(null);
    const { ok, data } = editing ? await tournamentsApi.update(editing, input, token) : await tournamentsApi.create(input, token);
    setBusy(false);
    if (!ok) { setError(data.error ?? 'Enregistrement impossible.'); return; }
    setForm(EMPTY); setEditing(null);
    await load();
  };

  const edit = (t: Tournament) => {
    setEditing(t.id);
    setError(null);
    setForm({ title: t.title, variant: t.variant, startsAt: toLocalInput(t.startsAt), durationMin: t.durationMin, weekly: t.weekly });
  };

  const cancel = async (t: Tournament) => {
    if (!window.confirm(`Annuler le tournoi « ${t.title} » ? Les joueurs en attente seront prévenus.`)) return;
    const { ok, data } = await tournamentsApi.cancel(t.id, token);
    if (!ok) setError(data.error ?? 'Annulation impossible.');
    await load();
  };

  return (
    <section className="panel" style={{ marginTop: 16 }}>
      <h2 className="admin-chart-title">Tournois</h2>
      <form onSubmit={submit} className="admin-tournament-form">
        <div className="field">
          <label htmlFor="trn-title">Titre</label>
          <input id="trn-title" value={form.title} maxLength={80} required
            onChange={e => setForm(f => ({ ...f, title: e.target.value }))} placeholder="Tournoi du dimanche" />
        </div>
        <div className="field">
          <label htmlFor="trn-variant">Variante</label>
          <select id="trn-variant" value={form.variant}
            onChange={e => setForm(f => ({ ...f, variant: e.target.value as Form['variant'] }))}>
            <option value="classic">Classique</option>
            <option value="mondoubleau">Mondoubleau</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="trn-start">Début (heure de votre appareil)</label>
          <input id="trn-start" type="datetime-local" value={form.startsAt} required
            onChange={e => setForm(f => ({ ...f, startsAt: e.target.value }))} />
        </div>
        <div className="field">
          <label htmlFor="trn-duration">Durée (minutes)</label>
          <input id="trn-duration" type="number" min={15} max={300} step={5} value={form.durationMin} required
            onChange={e => setForm(f => ({ ...f, durationMin: Number(e.target.value) }))} />
        </div>
        <label className="admin-checkbox">
          <input type="checkbox" checked={form.weekly} onChange={e => setForm(f => ({ ...f, weekly: e.target.checked }))} />
          Chaque semaine (le suivant est créé à la clôture)
        </label>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button className="btn btn--gold btn--sm" type="submit" disabled={busy}>{editing ? 'Enregistrer' : 'Créer le tournoi'}</button>
          {editing && <button className="btn btn--ghost btn--sm" type="button" onClick={() => { setEditing(null); setForm(EMPTY); }}>Annuler la modification</button>}
        </div>
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}

      {list && list.length === 0 && <p style={{ fontSize: 14, color: MUTED }}>Aucun tournoi.</p>}
      {list && list.length > 0 && (
        <div style={{ overflow: 'auto', maxHeight: 420, marginTop: 12 }}>
          <table className="admin-table">
            <thead>
              <tr><th>Tournoi</th><th>Début</th><th>Durée</th><th>Variante</th><th>Inscrits</th><th>État</th><th /></tr>
            </thead>
            <tbody>
              {list.map(t => (
                <tr key={t.id}>
                  <td><Link to={`/tournois/${t.id}`} style={{ color: 'var(--gold-soft)' }}>{t.title}</Link>{t.weekly && ' 🔁'}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{formatWhen(t.startsAt)}</td>
                  <td>{t.durationMin} min</td>
                  <td>{VARIANT_LABELS[t.variant]}</td>
                  <td>{t.players}</td>
                  <td>{PHASE_LABELS[t.phase]}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {t.phase === 'upcoming' && <button type="button" className="admin-link" onClick={() => edit(t)}>Modifier</button>}
                    {(t.phase === 'upcoming' || t.phase === 'running') && (
                      <> {' · '}<button type="button" className="admin-link" onClick={() => cancel(t)}>Annuler</button></>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
