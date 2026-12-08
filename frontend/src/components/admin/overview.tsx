import { Link } from 'react-router-dom';
import { adminApi } from '@/api/client';
import { BarChart, StatTile } from './charts';
import { formatDuration } from './scale';
import { useAdminData } from './useAdminData';
import { trendOf } from './trend';

// Onglet Accueil du tableau de bord (#363) : ce qui demande une action, les
// chiffres clés comparés à la période précédente, l'activité par jour.

const MUTED = 'rgba(244, 235, 214, 0.75)';

function ago(iso: string): string {
  const h = (Date.now() - new Date(iso).getTime()) / 3600e3;
  if (h < 1) return 'il y a moins d’une heure';
  if (h < 24) return `il y a ${Math.floor(h)} h`;
  return `le ${new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}`;
}

export function OverviewTab({ token, days, query }: { token: string; days: number; query: string }) {
  const { data, error } = useAdminData(() => adminApi.overview(days, token), [token, days]);
  if (error) return <p className="form-error" role="alert">{error}</p>;
  if (!data) return <p>Chargement…</p>;
  const { todo, kpis } = data;
  const t = todo.tournament;
  const when = t && new Date(t.startsAt).toLocaleString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const dayList = data.daily.map(d => d.day);

  return (
    <>
      <section aria-labelledby="admin-todo" className="admin-todo">
        <h2 id="admin-todo" className="admin-eyebrow">À traiter</h2>
        <div className="admin-todo__cards">
          <Link to={`/admin/moderation${query}`} className={`admin-card ${todo.openReports ? 'admin-card--alert' : ''}`}>
            <b>{todo.openReports === 0 ? 'Aucun signalement à traiter'
              : `${todo.openReports} signalement${todo.openReports > 1 ? 's' : ''} ouvert${todo.openReports > 1 ? 's' : ''}`}</b>
            {todo.oldestReport && <span>Le plus ancien : {todo.oldestReport.username}, {ago(todo.oldestReport.createdAt)}</span>}
            <span className="admin-card__cta">{todo.openReports ? 'Analyser →' : 'Voir la modération →'}</span>
          </Link>
          <Link to={`/admin/tournois${query}`} className="admin-card">
            {t ? (
              <>
                <b>{t.phase === 'running' ? `Tournoi en cours : ${t.title}` : `Prochain tournoi : ${t.title}`}</b>
                <span>
                  {t.phase === 'running' ? 'Commencé' : 'Le'} {when} · {t.players} inscrit{t.players > 1 ? 's' : ''}
                  {t.announcements.total > 0 && ` · annonces envoyées ${t.announcements.sent} / ${t.announcements.total}`}
                </span>
                <span className="admin-card__cta">Voir le tournoi →</span>
              </>
            ) : (
              <>
                <b>Aucun tournoi prévu</b>
                <span>Un tournoi annoncé par email fait revenir les joueurs.</span>
                <span className="admin-card__cta">Créer un tournoi →</span>
              </>
            )}
          </Link>
        </div>
      </section>

      <section className="admin-grid admin-grid--tiles" aria-label="Chiffres clés">
        <StatTile label="En ligne maintenant" value={data.live?.online ?? '—'}
          hint={data.live ? `${data.live.inGame} en partie · ${data.live.inQueue} en file` : 'Redis indisponible'} />
        <StatTile label="Joueurs actifs" value={kpis.activePlayers.value} trend={trendOf(kpis.activePlayers)} />
        <StatTile label="Parties en ligne" value={kpis.onlineGames.value} trend={trendOf(kpis.onlineGames)} />
        <StatTile label="Temps de jeu" value={formatDuration(kpis.playMinutes.value)} trend={trendOf(kpis.playMinutes)} />
        <StatTile label="Inscriptions" value={kpis.signups.value} trend={trendOf(kpis.signups, { percent: false })} />
      </section>

      <section className="admin-grid">
        <div className="panel">
          <BarChart title="Joueurs actifs par jour" days={dayList} series={[
            { key: 'active', label: 'Joueurs', values: data.daily.map(d => d.activePlayers) },
          ]} />
        </div>
        <div className="panel">
          <BarChart title="Parties en ligne par jour" days={dayList} series={[
            { key: 'online', label: 'En ligne', values: data.daily.map(d => d.onlineGames) },
          ]} />
        </div>
      </section>
      <p style={{ fontSize: 14, color: MUTED, margin: '12px 0 0' }}>
        Le détail est dans les onglets Joueurs, Parties et Audience, calculés seulement quand on les ouvre.
      </p>
    </>
  );
}
