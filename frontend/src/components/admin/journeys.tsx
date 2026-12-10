import { adminApi, type AdminJourneys, type JourneyGroup } from '@/api/client';
import { StatTile } from './charts';
import { Shares } from './insights';
import { SERIES, formatSeconds, percent } from './scale';
import { useAdminData } from './useAdminData';

// Onglet « Parcours » (#368) : où les visiteurs arrivent, ce qu'ils font, où ils
// partent. Les chiffres viennent de `/api/admin/stats/journeys`.

const MUTED = 'rgba(244, 235, 214, 0.65)';
const fmt = (n: number) => n.toLocaleString('fr-FR');
const pct = (part: number, whole: number) => {
  const p = percent(part, whole);
  return p === null ? '—' : `${p} %`;
};
const DEVICES: Record<string, string> = { mobile: 'Mobile', tablet: 'Tablette', desktop: 'Ordinateur' };
const MODES: Record<string, string> = { ai: 'Contre l’ordinateur', friend: 'Entre amis (même appareil)', online: 'En ligne' };
const LEVELS: Record<string, string> = { easy: 'Débutant', normal: 'Confirmé', hard: 'Expert' };
const HOME_TARGETS: Record<string, string> = {
  quick: 'Jouer contre l’ordinateur', options: 'Choisir les options', rules: 'Apprendre les règles', online: 'Jouer en ligne',
};
const LEAVE_HOW: Record<string, string> = { cancel: 'Recherche annulée', leave: 'Site quitté', error: 'Connexion perdue' };
const METHODS: Record<string, string> = { email: 'Email', google: 'Google', facebook: 'Facebook', apple: 'Apple' };

function Note({ children }: { children: React.ReactNode }) {
  return <p style={{ fontSize: 14, color: MUTED, margin: '0 0 8px' }}>{children}</p>;
}

function Bar({ value, max }: { value: number; max: number }) {
  return <div aria-hidden style={{ height: 4, borderRadius: 2, marginTop: 3, background: SERIES[0], width: `${max ? (value / max) * 100 : 0}%` }} />;
}

/** Entonnoir : chaque étape compte les visites qui l'ont atteinte. */
export function Funnel({ funnel }: { funnel: AdminJourneys['funnel'] }) {
  const steps = [
    { label: 'Visites', n: funnel.visits },
    { label: 'Partie lancée', n: funnel.played },
    { label: 'Partie menée à son terme', n: funnel.finished },
    { label: 'Deuxième partie lancée', n: funnel.replayed },
    { label: 'Inscription', n: funnel.signup },
    { label: 'Partie en ligne', n: funnel.online },
  ];
  return (
    <div>
      <h3 className="admin-chart-title">Entonnoir des visites</h3>
      <Note>Part des visites qui atteignent chaque étape, et ce qu’il reste par rapport à l’étape précédente.</Note>
      <div className="admin-scroll"><table className="admin-table admin-table--nums">
        <thead><tr><th /><th>Visites</th><th>Sur le total</th><th>Sur l’étape d’avant</th></tr></thead>
        <tbody>
          {steps.map((s, i) => (
            <tr key={s.label}>
              <td style={{ width: '45%' }}>{s.label}<Bar value={s.n} max={funnel.visits} /></td>
              <td>{fmt(s.n)}</td>
              <td>{pct(s.n, funnel.visits)}</td>
              <td style={{ color: MUTED }}>{i === 0 ? '—' : pct(s.n, steps[i - 1].n)}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
    </div>
  );
}

function GroupTable({ title, rows, labelOf = (l: string) => l }: {
  title: string; rows: JourneyGroup[]; labelOf?: (l: string) => string;
}) {
  const max = Math.max(1, ...rows.map(r => r.visits));
  return (
    <div>
      <h3 className="admin-chart-title">{title}</h3>
      {rows.length === 0 ? <Note>Aucune visite.</Note> : (
        <div className="admin-scroll"><table className="admin-table admin-table--nums">
          <thead><tr><th /><th>Visites</th><th>Rebond</th><th>Ont joué</th><th>Inscrits</th></tr></thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.label}>
                <td style={{ width: '40%', maxWidth: 0 }}>
                  <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{labelOf(r.label)}</div>
                  <Bar value={r.visits} max={max} />
                </td>
                <td>{fmt(r.visits)}</td>
                <td>{pct(r.bounces, r.visits)}</td>
                <td>{pct(r.played, r.visits)}</td>
                <td>{fmt(r.signups)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </div>
  );
}

function PathCell({ label, value, max }: { label: string; value: number; max: number }) {
  return (
    <td style={{ width: '50%', maxWidth: 0 }}>
      <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</div>
      <Bar value={value} max={max} />
    </td>
  );
}

export function JourneysTab({ token, days }: { token: string; days: number }) {
  const { data, error } = useAdminData(() => adminApi.journeys(days, token), [token, days]);
  if (error) return <p className="form-error" role="alert">{error}</p>;
  if (!data) return <p>Chargement…</p>;
  const { totals, events } = data;
  const exitMax = Math.max(1, ...data.exits.map(e => e.exits));
  const entryMax = Math.max(1, ...data.entries.map(e => e.visits));
  const timeMax = Math.max(1, ...data.pageTimes.map(e => e.views));
  const q = events.queue;

  return (
    <>
      <section className="admin-grid admin-grid--tiles">
        <StatTile label="Visites" value={totals.visits} hint={`${fmt(totals.pages)} pages vues`} />
        <StatTile label="Rebond" value={pct(totals.bounces, totals.visits)} hint="une page, aucune action" />
        <StatTile label="Pages par visite" value={totals.visits ? (totals.pages / totals.visits).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) : '—'} />
        <StatTile label="Durée médiane" value={totals.medianMs === null ? '—' : formatSeconds(totals.medianMs / 1000)} hint="visites suivies, page visible" />
      </section>
      {totals.tracked < totals.visits && (
        <Note>
          {fmt(totals.visits - totals.tracked)} visites datent d’avant le suivi des parcours : elles sont regroupées par
          visiteur et par jour, sans durée ni actions. L’entonnoir ne compte que les {fmt(totals.tracked)} visites suivies.
        </Note>
      )}

      <section className="admin-grid">
        <div className="panel"><Funnel funnel={data.funnel} /></div>

        <div className="panel">
          <h3 className="admin-chart-title">Pages de sortie</h3>
          <Note>Dernière page vue de la visite. Taux de sortie : part des vues de cette page qui terminent la visite.</Note>
          {data.exits.length === 0 ? <Note>Aucune visite.</Note> : (
            <div className="admin-scroll"><table className="admin-table admin-table--nums">
              <thead><tr><th /><th>Sorties</th><th>Vues</th><th>Taux</th></tr></thead>
              <tbody>
                {data.exits.map(e => (
                  <tr key={e.label}>
                    <PathCell label={e.label} value={e.exits} max={exitMax} />
                    <td>{fmt(e.exits)}</td><td>{fmt(e.views)}</td><td>{pct(e.exits, e.views)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </div>

        <div className="panel">
          <h3 className="admin-chart-title">Pages d’arrivée</h3>
          <Note>Première page de la visite, et part des visites qui s’arrêtent là sans rien faire.</Note>
          {data.entries.length === 0 ? <Note>Aucune visite.</Note> : (
            <div className="admin-scroll"><table className="admin-table admin-table--nums">
              <thead><tr><th /><th>Visites</th><th>Rebond</th></tr></thead>
              <tbody>
                {data.entries.map(e => (
                  <tr key={e.label}>
                    <PathCell label={e.label} value={e.visits} max={entryMax} />
                    <td>{fmt(e.visits)}</td><td>{pct(e.bounces, e.visits)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </div>

        <div className="panel">
          <h3 className="admin-chart-title">Temps passé par page</h3>
          <Note>Durée médiane, page visible (un onglet en arrière-plan ne compte pas).</Note>
          {data.pageTimes.length === 0 ? <Note>Pas encore de mesure.</Note> : (
            <div className="admin-scroll"><table className="admin-table admin-table--nums">
              <thead><tr><th /><th>Vues</th><th>Médiane</th></tr></thead>
              <tbody>
                {data.pageTimes.map(p => (
                  <tr key={p.label}>
                    <PathCell label={p.label} value={p.views} max={timeMax} />
                    <td>{fmt(p.views)}</td><td>{formatSeconds(p.medianMs / 1000)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </div>

        <div className="panel"><GroupTable title="Par appareil" rows={data.devices} labelOf={l => DEVICES[l] ?? l} /></div>
        <div className="panel"><GroupTable title="Par origine" rows={data.origins} /></div>

        <div className="panel admin-grid__wide">
          <h3 className="admin-chart-title">Parties</h3>
          <Note>« Quittées » : bouton Quitter ou abandon. « Site quitté » : onglet fermé en pleine partie.</Note>
          {events.games.length === 0 ? <Note>Aucune partie suivie.</Note> : (
            <div className="admin-scroll"><table className="admin-table admin-table--nums">
              <thead><tr><th /><th>Lancées</th><th>Finies</th><th>Quittées</th><th>Site quitté</th><th>Avant l’abandon</th></tr></thead>
              <tbody>
                {events.games.map(g => (
                  <tr key={`${g.mode}-${g.difficulty}`}>
                    <td>{MODES[g.mode] ?? g.mode}{g.difficulty && <span style={{ color: MUTED }}> · {LEVELS[g.difficulty] ?? g.difficulty}</span>}</td>
                    <td>{fmt(g.started)}</td>
                    <td>{fmt(g.finished)} <span style={{ color: MUTED }}>({pct(g.finished, g.started)})</span></td>
                    <td>{fmt(g.quit)}</td>
                    <td>{fmt(g.left)}</td>
                    <td>{g.abandonMedianS === null ? '—' : formatSeconds(g.abandonMedianS)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </div>

        <div className="panel">
          <h3 className="admin-chart-title">Moment des abandons</h3>
          <Note>Toutes parties confondues : à la coupe, ou pendant quelle main.</Note>
          <Shares rows={events.abandonMoments.map(m => ({ label: m.label, n: m.count }))} />
        </div>

        <div className="panel">
          <h3 className="admin-chart-title">Recherche d’adversaire</h3>
          <Note>
            {fmt(q.joins)} recherches · {fmt(q.found)} adversaires trouvés ({pct(q.found, q.joins)})
            {q.foundMedianS !== null && <>, attente médiane {formatSeconds(q.foundMedianS)}</>}
            {' '}· {fmt(q.left)} abandons{q.leftMedianS !== null && <> après {formatSeconds(q.leftMedianS)} (médiane)</>}.
          </Note>
          <Shares rows={q.leftBy.map(r => ({ label: LEAVE_HOW[r.how] ?? r.how, n: r.count }))} />
          <h3 className="admin-chart-title" style={{ marginTop: 12 }}>Attente avant d’abandonner la recherche</h3>
          <Shares rows={q.leftWaits.map(w => ({ label: w.label, n: w.count }))} />
        </div>

        <div className="panel">
          <h3 className="admin-chart-title">Boutons de l’accueil</h3>
          <Shares rows={events.homeClicks.map(c => ({ label: HOME_TARGETS[c.label] ?? c.label, n: c.count }))} />
          <h3 className="admin-chart-title" style={{ marginTop: 12 }}>Règles consultées</h3>
          <Shares rows={events.rulesOpens.map(c => ({ label: c.label === 'game' ? 'Aide-mémoire en partie' : 'Page des règles', n: c.count }))} />
          <h3 className="admin-chart-title" style={{ marginTop: 12 }}>Inscriptions</h3>
          <Note>
            Formulaire ouvert {fmt(events.signups.started)} fois · comptes créés :{' '}
            {events.signups.done.length === 0 ? 'aucun'
              : events.signups.done.map(d => `${fmt(d.count)} (${METHODS[d.label] ?? d.label})`).join(', ')}.
          </Note>
        </div>
      </section>

      <section className="panel" style={{ marginTop: 16 }}>
        <h2 className="admin-chart-title">Erreurs JavaScript</h2>
        <Note>Erreurs rencontrées par les visiteurs (trois au plus par page chargée). Actions conservées {Math.round(data.eventRetentionDays / 30.4)} mois.</Note>
        {events.errors.length === 0 ? <Note>Aucune erreur sur la période.</Note> : (
          <div className="admin-scroll"><table className="admin-table admin-table--nums">
            <thead><tr><th>Message</th><th>Nombre</th><th>Dernière</th></tr></thead>
            <tbody>
              {events.errors.map(e => (
                <tr key={e.label}>
                  <td style={{ wordBreak: 'break-word' }}>{e.label}</td>
                  <td>{fmt(e.count)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{new Date(e.last).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>
    </>
  );
}
