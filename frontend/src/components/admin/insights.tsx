import { useState } from 'react';
import type { HeatmapCell, OnlineEndCounts, PlayTimeBucketCounts, RetentionWeek } from '@/api/client';
import { SERIES, heatAlpha, percent, shortDay } from './scale';

// Statistiques d'activité du tableau de bord (#346) : affluence, rétention,
// répartition du temps de jeu, fins des parties en ligne.

const MUTED = 'rgba(244, 235, 214, 0.65)';
const DOWS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const fmt = (n: number) => n.toLocaleString('fr-FR');
const plural = (n: number, word: string) => `${fmt(n)} ${word}${n > 1 ? 's' : ''}`;

/** Parties par jour de la semaine et heure de début (heure de Paris). */
export function Heatmap({ cells }: { cells: HeatmapCell[] }) {
  const [onlineOnly, setOnlineOnly] = useState(false);
  const value = (dow: number, hour: number) => {
    const c = cells.find(x => x.dow === dow && x.hour === hour);
    return c ? (onlineOnly ? c.online : c.games) : 0;
  };
  const max = Math.max(0, ...cells.map(c => (onlineOnly ? c.online : c.games)));
  const what = onlineOnly ? 'partie en ligne' : 'partie';
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
        <h3 className="admin-chart-title">Heures d’affluence</h3>
        <div role="group" aria-label="Parties comptées" style={{ display: 'flex', gap: 6 }}>
          <button className={`btn btn--sm ${onlineOnly ? 'btn--ghost' : 'btn--gold'}`} aria-pressed={!onlineOnly} onClick={() => setOnlineOnly(false)}>Toutes</button>
          <button className={`btn btn--sm ${onlineOnly ? 'btn--gold' : 'btn--ghost'}`} aria-pressed={onlineOnly} onClick={() => setOnlineOnly(true)}>En ligne</button>
        </div>
      </div>
      <p style={{ fontSize: 14, color: MUTED, margin: '0 0 8px' }}>Parties par heure de début, heure de Paris.</p>
      <div style={{ overflowX: 'auto' }}>
        <table className="admin-heatmap">
          <thead>
            <tr>
              <th />
              {HOURS.filter(h => h % 3 === 0).map(h => <th key={h} colSpan={3}>{h} h</th>)}
            </tr>
          </thead>
          <tbody>
            {DOWS.map((name, i) => (
              <tr key={name}>
                <th scope="row">{name.slice(0, 3)}.</th>
                {HOURS.map(h => {
                  const v = value(i + 1, h);
                  const label = `${name}, ${h} h : ${plural(v, what)}`;
                  return (
                    <td key={h} title={label} aria-label={label}>
                      <span aria-hidden style={{ background: SERIES[0], opacity: heatAlpha(v, max) }} />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {max === 0 && <p style={{ fontSize: 14, color: MUTED }}>Aucune partie sur la période.</p>}
    </div>
  );
}

function Rate({ r }: { r: { eligible: number; returned: number } }) {
  const p = percent(r.returned, r.eligible);
  if (p === null) return <span style={{ color: MUTED }} title="Inscrits trop récents pour le mesurer">—</span>;
  return <span title={`${fmt(r.returned)} sur ${fmt(r.eligible)}`}>{p} % <span style={{ color: MUTED }}>({fmt(r.returned)}/{fmt(r.eligible)})</span></span>;
}

/** Part des inscrits de chaque semaine revenus jouer à J+1, J+7, J+30. */
export function RetentionTable({ weeks }: { weeks: RetentionWeek[] }) {
  return (
    <div>
      <h3 className="admin-chart-title">Rétention</h3>
      <p style={{ fontSize: 14, color: MUTED, margin: '0 0 8px' }}>
        Inscrits qui ont joué au moins 1, 7 ou 30 jours après leur inscription, par semaine d’inscription.
      </p>
      {weeks.length === 0 ? <p style={{ fontSize: 14, color: MUTED }}>Aucune inscription sur la période.</p> : (
        <div style={{ maxHeight: 320, overflow: 'auto' }}>
          <table className="admin-table">
            <thead><tr><th>Semaine du</th><th>Inscrits</th><th>J+1</th><th>J+7</th><th>J+30</th></tr></thead>
            <tbody>
              {[...weeks].reverse().map(w => (
                <tr key={w.week}>
                  <td>{shortDay(w.week)}</td>
                  <td>{fmt(w.signups)}</td>
                  <td><Rate r={w.d1} /></td>
                  <td><Rate r={w.d7} /></td>
                  <td><Rate r={w.d30} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function Shares({ rows }: { rows: Array<{ label: string; n: number }> }) {
  const total = rows.reduce((s, r) => s + r.n, 0);
  return (
    <table className="admin-table">
      <tbody>
        {rows.map(r => (
          <tr key={r.label}>
            <td style={{ width: '60%' }}>
              {r.label}
              <div aria-hidden style={{ height: 4, borderRadius: 2, marginTop: 3, background: SERIES[0], width: `${total ? (r.n / total) * 100 : 0}%` }} />
            </td>
            <td>{fmt(r.n)}</td>
            <td style={{ color: MUTED }}>{total ? `${percent(r.n, total)} %` : '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Joueurs de la période répartis par temps de jeu total. */
export function PlayTimeBuckets({ buckets }: { buckets: PlayTimeBucketCounts }) {
  return (
    <div>
      <h3 className="admin-chart-title">Joueurs par temps de jeu</h3>
      <p style={{ fontSize: 14, color: MUTED, margin: '0 0 8px' }}>Temps de jeu total de chaque joueur sur la période.</p>
      <Shares rows={[
        { label: 'Moins de 10 min', n: buckets.under10 },
        { label: '10 à 60 min', n: buckets.under60 },
        { label: '1 à 5 h', n: buckets.under300 },
        { label: 'Plus de 5 h', n: buckets.over300 },
      ]} />
    </div>
  );
}

/** Fin des parties en ligne : menées au bout, abandonnées, temps écoulé. */
export function OnlineEnds({ ends }: { ends: OnlineEndCounts }) {
  const rows = [
    { label: 'Terminées normalement', n: ends.normal },
    { label: 'Abandonnées', n: ends.abandon },
    { label: 'Temps écoulé (déconnexion)', n: ends.timeout },
  ];
  if (ends.unknown) rows.push({ label: 'Non renseigné (avant cette version)', n: ends.unknown });
  return (
    <div>
      <h3 className="admin-chart-title">Fin des parties en ligne</h3>
      <p style={{ fontSize: 14, color: MUTED, margin: '0 0 8px' }}>Les matchs annulés à la coupe ne sont pas enregistrés.</p>
      <Shares rows={rows} />
    </div>
  );
}
