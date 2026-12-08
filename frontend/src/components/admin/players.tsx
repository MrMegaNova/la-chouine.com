import { useEffect, useState, type FormEvent } from 'react';
import { adminApi, type AdminPlayerSheet, type AdminPlayers, type GameKind, type PlayerSort } from '@/api/client';
import { BarChart } from './charts';
import { formatDuration } from './scale';
import { ModerationRecord } from './reports';

// Statistiques par joueur du tableau de bord (#346) : tableau trié et paginé
// côté serveur, et fiche d'un joueur.

const MUTED = 'rgba(244, 235, 214, 0.65)';
const KINDS: Record<GameKind, string> = { ranked: 'Classée', friendly: 'Amicale', ai: 'Ordinateur', local: 'Locale' };
const ENDS = { abandon: 'abandon', timeout: 'temps écoulé' } as const;
const fmt = (n: number) => n.toLocaleString('fr-FR');
const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('fr-FR') : '—');
const dateTime = (iso: string) => new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

// Colonnes triables : sens par défaut au premier clic.
const COLUMNS: Array<{ key: PlayerSort | null; label: string; first?: 'asc' | 'desc' }> = [
  { key: 'username', label: 'Joueur', first: 'asc' },
  { key: 'createdAt', label: 'Inscription' },
  { key: 'lastGame', label: 'Dernière partie' },
  { key: 'minutes', label: 'Temps de jeu' },
  { key: null, label: 'Moyenne' },
  { key: 'games', label: 'Parties' },
  { key: null, label: 'Classées · amicales · ordi · locales' },
  { key: null, label: 'Classique · Mondoubleau' },
  { key: 'wins', label: 'Victoires · défaites' },
  { key: 'ratingClassic', label: 'Elo classique' },
  { key: 'ratingMondoubleau', label: 'Elo Mondoubleau' },
];

export function PlayersPanel({ token, days }: { token: string; days: number }) {
  const [sort, setSort] = useState<PlayerSort>('minutes');
  const [dir, setDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [data, setData] = useState<AdminPlayers | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    adminApi.players({ days, sort, dir, page, q }, token).then(({ ok, data: body }) => {
      if (!active) return;
      if (ok) { setData(body); setError(null); } else setError(body.error ?? 'Chargement impossible.');
    });
    return () => { active = false; };
  }, [token, days, sort, dir, page, q]);

  const sortBy = (key: PlayerSort, first: 'asc' | 'desc' = 'desc') => {
    if (key === sort) setDir(d => (d === 'asc' ? 'desc' : 'asc'));
    else { setSort(key); setDir(first); }
    setPage(1);
  };
  const submit = (e: FormEvent) => { e.preventDefault(); setQ(search.trim()); setPage(1); };
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <section className="panel" style={{ marginTop: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
        <h2 className="admin-chart-title">Joueurs</h2>
        <form onSubmit={submit} role="search" className="admin-search">
          <div className="field">
            <input
              type="search" placeholder="Pseudo" aria-label="Chercher un pseudo"
              value={search} onChange={e => setSearch(e.target.value)} maxLength={40}
            />
          </div>
          <button className="btn btn--sm btn--ghost" type="submit">Chercher</button>
        </form>
      </div>
      <p style={{ fontSize: 14, color: MUTED, margin: '0 0 8px' }}>
        Activité sur la période choisie ; dernière partie et Elo à ce jour. Cliquez un pseudo pour ouvrir sa fiche.
      </p>

      {selected && <PlayerSheet id={selected} days={days} token={token} onClose={() => setSelected(null)} />}
      {error && <p className="form-error" role="alert">{error}</p>}

      {data && (
        <>
          <div style={{ overflow: 'auto', maxHeight: 640 }}>
            <table className="admin-table admin-players">
              <thead>
                <tr>
                  {COLUMNS.map(c => (
                    <th key={c.label} aria-sort={c.key === sort ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                      {c.key ? (
                        <button type="button" className="admin-sort" onClick={() => sortBy(c.key!, c.first)}>
                          {c.label}{c.key === sort ? (dir === 'asc' ? ' ▲' : ' ▼') : ''}
                        </button>
                      ) : c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.players.map(p => (
                  <tr key={p.id} className={p.id === selected ? 'is-selected' : undefined}>
                    <td>
                      <button type="button" className="admin-link" onClick={() => setSelected(p.id)}>{p.username}</button>
                    </td>
                    <td>{date(p.createdAt)}</td>
                    <td>{date(p.lastGame)}</td>
                    <td>{formatDuration(p.minutes)}</td>
                    <td>{p.averageMinutes === null ? '—' : `${p.averageMinutes.toLocaleString('fr-FR')} min`}</td>
                    <td>{fmt(p.games)}</td>
                    <td>{[p.byKind.ranked, p.byKind.friendly, p.byKind.ai, p.byKind.local].map(fmt).join(' · ')}</td>
                    <td>{fmt(p.byVariant.classic)} · {fmt(p.byVariant.mondoubleau)}</td>
                    <td>{fmt(p.wins)} · {fmt(p.losses)}</td>
                    <td>{p.ratings.classic}</td>
                    <td>{p.ratings.mondoubleau}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.players.length === 0 && <p style={{ fontSize: 14, color: MUTED }}>Aucun joueur.</p>}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10, fontSize: 14 }}>
            <button className="btn btn--sm btn--ghost" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Précédents</button>
            <span>Page {page} sur {pages} · {plural(data.total)}</span>
            <button className="btn btn--sm btn--ghost" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>Suivants</button>
          </div>
        </>
      )}
    </section>
  );
}

const plural = (n: number) => `${fmt(n)} joueur${n > 1 ? 's' : ''}`;

function PlayerSheet({ id, days, token, onClose }: { id: string; days: number; token: string; onClose: () => void }) {
  const [data, setData] = useState<AdminPlayerSheet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    adminApi.player(id, days, token).then(({ ok, data: body }) => {
      if (!active) return;
      if (ok) { setData(body); setError(null); } else setError(body.error ?? 'Chargement impossible.');
    });
    return () => { active = false; };
  }, [id, days, token, reload]);

  const shown = data?.player.id === id ? data : null;
  const totalMinutes = shown?.daily.reduce((s, d) => s + d.minutes, 0) ?? 0;

  return (
    <div className="admin-sheet" aria-live="polite">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
        <h3 className="admin-chart-title">{shown ? shown.player.username : 'Fiche du joueur'}</h3>
        <button type="button" className="btn btn--sm btn--ghost" onClick={onClose}>Fermer</button>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!shown && !error && <p>Chargement…</p>}
      {shown && (
        <>
          <p style={{ fontSize: 14, color: MUTED, margin: '0 0 8px' }}>
            Inscrit le {date(shown.player.createdAt)}{shown.player.emailVerified ? '' : ' (email non vérifié)'} ·
            Elo {shown.player.ratings.classic} en classique, {shown.player.ratings.mondoubleau} en Mondoubleau ·
            {' '}{formatDuration(totalMinutes)} de jeu sur {shown.days} jours
          </p>
          <BarChart title="Temps de jeu par jour" unit="min" days={shown.daily.map(d => d.day)} series={[
            { key: 'minutes', label: 'Minutes', values: shown.daily.map(d => d.minutes) },
          ]} />
          <h4 className="admin-chart-title" style={{ fontSize: 17, marginTop: 12 }}>Modération</h4>
          <ModerationRecord record={shown.record} token={token} onChange={() => setReload(n => n + 1)} />
          <h4 className="admin-chart-title" style={{ fontSize: 17, marginTop: 12 }}>Dernières parties</h4>
          {shown.recentGames.length === 0 ? <p style={{ fontSize: 14, color: MUTED }}>Aucune partie.</p> : (
            <div style={{ overflow: 'auto', maxHeight: 320 }}>
              <table className="admin-table">
                <thead>
                  <tr><th>Fin</th><th>Type</th><th>Variante</th><th>Adversaire</th><th>Résultat</th><th>Durée</th><th>Elo</th></tr>
                </thead>
                <tbody>
                  {shown.recentGames.map((g, i) => (
                    <tr key={`${g.endedAt}-${i}`}>
                      <td style={{ whiteSpace: 'nowrap' }}>{dateTime(g.endedAt)}</td>
                      <td>{KINDS[g.kind]}</td>
                      <td>{g.variant === 'mondoubleau' ? 'Mondoubleau' : 'Classique'}</td>
                      <td>{g.opponents ?? '—'}</td>
                      <td>
                        {g.won === null ? '—' : g.won ? 'Victoire' : 'Défaite'}
                        {g.endReason && g.endReason !== 'normal' && <span style={{ color: MUTED }}> ({ENDS[g.endReason]})</span>}
                      </td>
                      <td>{formatDuration(g.minutes)}</td>
                      <td>{g.ratingDelta === null ? '—' : g.ratingDelta > 0 ? `+${g.ratingDelta}` : g.ratingDelta}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
