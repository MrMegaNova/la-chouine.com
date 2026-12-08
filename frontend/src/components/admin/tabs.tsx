import { useState } from 'react';
import { adminApi, type AdminSite, type BannerText, type ServerRelease } from '@/api/client';
import { BannerView } from '@/components/HomeBanner';
import { playerFoot, VISITOR_FOOT } from '@/components/bannerFoot';
import { BarChart, LineChart, RankedTable, StatTile } from './charts';
import { Heatmap, OnlineEnds, PlayTimeBuckets, RetentionTable } from './insights';
import { PlayersPanel } from './players';
import { formatDuration as hours } from './scale';
import { useAdminData } from './useAdminData';

// Onglets Joueurs, Parties, Audience et Site du tableau de bord (#363). Les
// graphiques sont ceux de l'ancienne page unique, répartis par sujet ; chaque
// onglet ne charge que ses données.

const DEVICES: Record<string, string> = { mobile: 'Téléphone', tablet: 'Tablette', desktop: 'Ordinateur' };
const countryName = (code: string) => {
  if (code === '??') return 'Inconnu';
  try { return new Intl.DisplayNames(['fr'], { type: 'region' }).of(code) ?? code; } catch { return code; }
};

function Status({ data, error }: { data: unknown; error: string | null }) {
  if (error) return <p className="form-error" role="alert">{error}</p>;
  if (!data) return <p>Chargement…</p>;
  return null;
}

export function PlayersTab({ token, days }: { token: string; days: number }) {
  const { data, error } = useAdminData(() => adminApi.playersStats(days, token), [token, days]);
  if (!data) return <Status data={data} error={error} />;
  const dayList = data.daily.map(d => d.day);
  const signups = data.daily.reduce((n, d) => n + d.signups, 0);
  return (
    <>
      <section className="admin-grid admin-grid--tiles">
        <StatTile label="Comptes" value={data.players.total} hint={`${data.players.verified} vérifiés`} />
        <StatTile label="Joueurs actifs" value={data.players.active7d}
          hint={`${data.players.active1d} sur 24 h · ${data.players.active30d} sur 30 j`} />
        <StatTile label="Inscriptions" value={signups} hint={`sur ${data.days} jours`} />
      </section>
      <section className="admin-grid">
        <div className="panel">
          <BarChart title="Joueurs actifs par jour" days={dayList} series={[
            { key: 'active', label: 'Joueurs', values: data.daily.map(d => d.activePlayers) },
          ]} />
        </div>
        <div className="panel">
          <BarChart title="Inscriptions par jour" days={dayList} series={[
            { key: 'signups', label: 'Inscriptions', values: data.daily.map(d => d.signups) },
          ]} />
        </div>
        <div className="panel">
          <LineChart title="Nombre de comptes" days={dayList} series={[
            { key: 'total', label: 'Comptes', values: data.daily.map(d => d.totalUsers) },
          ]} />
        </div>
        <div className="panel"><RetentionTable weeks={data.retention} /></div>
        <div className="panel"><PlayTimeBuckets buckets={data.playTimeBuckets} /></div>
      </section>
      <PlayersPanel token={token} days={days} />
    </>
  );
}

export function GamesTab({ token, days }: { token: string; days: number }) {
  const { data, error } = useAdminData(() => adminApi.gamesStats(days, token), [token, days]);
  if (!data) return <Status data={data} error={error} />;
  const dayList = data.daily.map(d => d.day);
  const online = data.daily.reduce((n, d) => n + d.games.online, 0);
  const ai = data.daily.reduce((n, d) => n + d.games.ai, 0);
  return (
    <>
      <section className="admin-grid admin-grid--tiles">
        <StatTile label="Temps de jeu" value={hours(data.playTime.totalMinutes)}
          hint={data.playTime.averageMinutes !== null
            ? `${data.playTime.averageMinutes.toLocaleString('fr-FR')} min par partie` : 'aucune partie chronométrée'} />
        <StatTile label="Parties en ligne" value={online} hint={`sur ${data.days} jours`} />
        <StatTile label="Contre l’ordinateur" value={ai} hint={`sur ${data.days} jours`} />
      </section>
      <section className="admin-grid">
        <div className="panel">
          <BarChart title="Parties par jour" days={dayList} series={[
            { key: 'online', label: 'En ligne', values: data.daily.map(d => d.games.online) },
            { key: 'ai', label: 'Contre l’ordinateur', values: data.daily.map(d => d.games.ai) },
            { key: 'other', label: 'Entre amis (local)', values: data.daily.map(d => d.games.other) },
          ]} />
        </div>
        <div className="panel">
          <BarChart title="Temps de jeu par jour" unit="min" days={dayList} series={[
            { key: 'minutes', label: 'Minutes', values: data.daily.map(d => d.playMinutes) },
          ]} />
        </div>
        <div className="panel"><Heatmap cells={data.heatmap} /></div>
        <div className="panel"><OnlineEnds ends={data.onlineEnds} /></div>
      </section>
    </>
  );
}

export function AudienceTab({ token, days }: { token: string; days: number }) {
  const { data, error } = useAdminData(() => adminApi.audience(days, token), [token, days]);
  if (!data) return <Status data={data} error={error} />;
  const v = data.visits;
  return (
    <>
      <section className="admin-grid admin-grid--tiles">
        <StatTile label="Visites" value={v.totals.visits} hint={`${v.totals.visitor_days} visiteurs-jours`} />
      </section>
      <section className="admin-grid">
        <div className="panel">
          <LineChart title="Visites par jour" days={v.byDay.map(d => d.day)} series={[
            { key: 'visits', label: 'Pages vues', values: v.byDay.map(d => d.visits) },
            { key: 'visitors', label: 'Visiteurs uniques', values: v.byDay.map(d => d.visitors) },
          ]} />
        </div>
        <div className="panel"><RankedTable title="Pays" rows={v.countries} labelOf={countryName} /></div>
        <div className="panel"><RankedTable title="Villes" rows={v.cities} /></div>
        <div className="panel"><RankedTable title="Pages" rows={v.pages} /></div>
        <div className="panel"><RankedTable title="Sites d’origine" rows={v.referrers} /></div>
        <div className="panel"><RankedTable title="Appareils" rows={v.devices} labelOf={l => DEVICES[l] ?? l} /></div>
        <div className="panel">
          <RankedTable
            title="Campagnes"
            rows={v.campaigns}
            extra={{ title: 'Inscrits', value: r => r.signups }}
            empty="Aucune arrivée par lien suivi. Ajoutez ?src=nom à vos liens, par exemple la-chouine.com/?src=affiche."
          />
        </div>
      </section>

      <section className="panel" style={{ marginTop: 16 }}>
        <h2 className="admin-chart-title">Dernières visites</h2>
        <p style={{ fontSize: 14, opacity: 0.75, marginBottom: 8 }}>
          Adresses IP effacées après {data.ipRetentionDays} jours. Localisation approximative :{' '}
          {data.geoSource === 'MaxMind GeoLite2'
            ? <>données GeoLite2 de <a href="https://www.maxmind.com" target="_blank" rel="noreferrer noopener" style={{ color: 'var(--gold-soft)' }}>MaxMind</a>.</>
            : <>IP Geolocation by <a href="https://db-ip.com" target="_blank" rel="noreferrer noopener" style={{ color: 'var(--gold-soft)' }}>DB-IP</a>.</>}
        </p>
        <div style={{ overflow: 'auto', maxHeight: 520 }}>
          <table className="admin-table">
            <thead>
              <tr><th>Date</th><th>Page</th><th>Joueur</th><th>IP</th><th>Lieu</th><th>Appareil</th><th>Origine</th></tr>
            </thead>
            <tbody>
              {v.recent.map((r, i) => (
                <tr key={`${r.at}-${i}`}>
                  <td style={{ whiteSpace: 'nowrap' }}>{new Date(r.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</td>
                  <td>{r.path}</td>
                  <td>{r.username ?? '—'}</td>
                  <td style={{ fontVariantNumeric: 'tabular-nums' }}>{r.ip ?? 'effacée'}</td>
                  <td>{[r.city, r.region, r.country && countryName(r.country)].filter(Boolean).join(', ') || '—'}</td>
                  <td>{DEVICES[r.device] ?? r.device}</td>
                  <td>{[r.source && `campagne « ${r.source} »`, r.referrer].filter(Boolean).join(' · ') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

// Version de l'interface, posée à la construction de l'image.
const UI_VERSION = import.meta.env.VITE_APP_VERSION || 'dev';

export function Versions({ server }: { server: ServerRelease }) {
  const started = new Date(server.startedAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
  const mismatch = server.version !== UI_VERSION;
  return (
    <div className="admin-versions" aria-label="Versions déployées">
      <span>Serveur <b>{server.version}</b>{server.commit && ` (${server.commit})`} · démarré le {started}</span>
      <span>Interface <b>{UI_VERSION}</b></span>
      {mismatch && (
        <span className="admin-versions__warn" role="note">
          ⚠ Versions différentes : redéployez le frontend, ou rechargez la page sans cache (Ctrl+Maj+R).
        </span>
      )}
    </div>
  );
}

const FIELDS: Array<{ key: keyof BannerText; label: string; multiline?: boolean }> = [
  { key: 'eyebrow', label: 'Petit titre' },
  { key: 'headline', label: 'Accroche' },
  { key: 'body', label: 'Texte', multiline: true },
];
const shortDate = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });

/** Encart de la page d'accueil (#364) : texte, affichage, aperçu, compteurs. */
function BannerEditor({ initial, token }: { initial: AdminSite['banner']; token: string }) {
  const [saved, setSaved] = useState(initial);
  const [form, setForm] = useState({ enabled: initial.enabled, eyebrow: initial.eyebrow, headline: initial.headline, body: initial.body });
  const [mode, setMode] = useState<'player' | 'visitor'>('player');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const dirty = (['enabled', 'eyebrow', 'headline', 'body'] as const).some(k => form[k] !== saved[k]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const { ok, data } = await adminApi.saveBanner(form, token);
    setBusy(false);
    if (!ok) { setMessage({ ok: false, text: data.error ?? 'Enregistrement impossible.' }); return; }
    setSaved(s => ({ ...s, ...data.banner }));
    setMessage({ ok: true, text: data.banner.version !== saved.version
      ? 'Enregistré. L’encart réapparaît chez ceux qui l’avaient fermé.' : 'Enregistré.' });
  };

  const link = mode === 'player'
    ? { label: 'Votre lien d’invitation', url: 'https://la-chouine.com/i/abc234', foot: playerFoot(2) }
    : { label: 'L’adresse du site', url: 'https://la-chouine.com', foot: VISITOR_FOOT };
  const { stats } = saved;

  return (
    <div className="admin-banner">
      <form className="panel admin-banner__form" onSubmit={save}>
        <h2 className="admin-chart-title" style={{ margin: 0 }}>Encart de la page d’accueil</h2>
        <label className="admin-banner__check">
          <input type="checkbox" checked={form.enabled} onChange={e => setForm(f => ({ ...f, enabled: e.target.checked }))} />
          Afficher l’encart
        </label>
        {FIELDS.map(({ key, label, multiline }) => {
          const max = saved.limits[key];
          const props = {
            id: `banner-${key}`, value: form[key], maxLength: max,
            onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm(f => ({ ...f, [key]: e.target.value })),
          };
          return (
            <div className="field" key={key}>
              <label htmlFor={props.id}>{label} <span className="admin-banner__count">{form[key].length} / {max}</span></label>
              {multiline ? <textarea rows={4} {...props} /> : <input {...props} required={key === 'headline'} />}
            </div>
          );
        })}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="submit" className="btn btn--gold" disabled={busy || !dirty}>Enregistrer</button>
          <button type="button" className="btn btn--ghost" onClick={() => setForm(f => ({ ...f, ...saved.defaults }))}>Texte par défaut</button>
        </div>
        <div role="status">
          {message && <p className={message.ok ? 'form-ok' : 'form-error'} style={{ margin: 0 }}>{message.text}</p>}
        </div>
        <p className="admin-banner__help">
          Les boutons « Partager » et « Copier le lien » sont ajoutés seuls : lien d’invitation personnel pour un joueur
          connecté, adresse du site pour un visiteur. Changer le texte fait réapparaître l’encart chez ceux qui l’avaient fermé.
        </p>
        <p className="admin-banner__help">
          {saved.since ? `Texte affiché depuis le ${shortDate(saved.since)}` : 'Texte par défaut'} · {stats.share} partage{stats.share > 1 ? 's' : ''}
          {' '}· {stats.copy} copie{stats.copy > 1 ? 's' : ''} du lien · fermé {stats.close} fois
        </p>
      </form>

      <section className="admin-banner__preview" aria-label="Aperçu de l’encart">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <h2 className="admin-eyebrow" style={{ margin: 0 }}>Aperçu</h2>
          <div role="group" aria-label="Aperçu pour" style={{ display: 'flex', gap: 6 }}>
            {([['player', 'Joueur connecté'], ['visitor', 'Visiteur']] as const).map(([id, label]) => (
              <button key={id} type="button" className={`btn btn--sm ${mode === id ? 'btn--gold' : 'btn--ghost'}`}
                aria-pressed={mode === id} onClick={() => setMode(id)}>{label}</button>
            ))}
          </div>
        </div>
        {form.enabled && form.headline.trim()
          ? <BannerView text={form} link={link} canShare onShare={() => {}} onCopy={() => {}} onClose={() => {}} />
          : <p className="panel" style={{ margin: 0 }}>
              {form.enabled ? 'Écrivez une accroche pour voir l’encart.'
                : 'L’encart est masqué : la page d’accueil passe directement à « Trois façons de jouer ».'}
            </p>}
      </section>
    </div>
  );
}

export function SiteTab({ token }: { token: string }) {
  const { data, error } = useAdminData(() => adminApi.site(token), [token]);
  if (!data) return <Status data={data} error={error} />;
  return (
    <>
      <BannerEditor initial={data.banner} token={token} />
      <section className="panel">
        <h2 className="admin-chart-title">Versions</h2>
        <Versions server={data.server} />
      </section>
    </>
  );
}
