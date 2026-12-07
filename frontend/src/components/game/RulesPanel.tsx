import { useEffect, useRef } from 'react';
import type { GameState } from '@/game/types';
import styles from './RulesPanel.module.scss';

// Aide-mémoire des règles, ouvert depuis la table de jeu : l'essentiel pour une
// partie en cours, adapté à sa variante, au nombre de joueurs et au nombre de
// coups à gagner. Les règles complètes (/regles) s'ouvrent dans un nouvel
// onglet : la table est un overlay hors <Routes>, un lien même-onglet ne
// quitterait pas la partie. Sur ordinateur, le panneau se place à côté du tapis
// (on peut continuer à jouer) ; sur mobile, il monte en feuille depuis le bas.

const CARD_VALUES: [string, number][] = [['As', 11], ['10', 10], ['R', 4], ['D', 3], ['V', 2], ['9 8 7', 0]];

const ANNOUNCES_2P: [string, string][] = [
  ['Mariage (R + D)', '20 · 40 à l’atout'],
  ['Tierce (R + D + V)', '30 · 60'],
  ['Quarteron (A + R + D + V)', '40 · 80'],
  ['Quinte (5 brisques)', '50'],
];
const ANNOUNCES_MULTI: [string, string][] = [
  ['Mariage (R + D)', '20 · 40 à l’atout'],
  ['Trente (3 brisques)', '30'],
];

export function RulesPanel({ variant, playerCount, target, online, onClose }: {
  variant: GameState['variant'];
  playerCount: number;
  target: number;
  online: boolean;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const mondoubleau = variant === 'mondoubleau';
  const duo = playerCount === 2;
  const announces = duo ? ANNOUNCES_2P : ANNOUNCES_MULTI;
  const chouine = duo ? 'Chouine (A + 10 + R + D + V)' : 'Chouine (R + D + V)';

  return (
    <>
      <div className={styles.backdrop} onClick={onClose} aria-hidden="true" />
      <aside id="rules-panel" className={styles.panel} aria-labelledby="rules-panel-title">
        <div className={styles.head}>
          <h2 id="rules-panel-title" className={styles.title}>Aide-mémoire</h2>
          <span className={styles.tag}>
            {mondoubleau ? 'Mondoubleau' : 'Classique'} · {playerCount} joueurs
          </span>
          <button ref={closeRef} type="button" className="btn btn--ghost btn--sm"
            onClick={onClose} aria-label="Fermer l’aide-mémoire">✕</button>
        </div>

        <div className={styles.body}>
          <section>
            <h3 className={styles.h}>Ordre et valeur des cartes</h3>
            <div className={styles.values}>
              {CARD_VALUES.map(([rank, pts]) => (
                <div key={rank} className={styles.value}><b>{rank}</b>{pts}</div>
              ))}
            </div>
            <p>Le 10 bat le Roi : ce n’est pas l’ordre de la bataille.</p>
          </section>

          {mondoubleau && (
            <section>
              <h3 className={styles.h}>L’atout (Mondoubleau)</h3>
              <p>Pas de retourne : on joue sans atout jusqu’à ce qu’un joueur ayant la main annonce
                {duo ? ' un mariage, une tierce ou un quarteron' : ' un mariage'}. La couleur de
                l’annonce devient l’atout.</p>
            </section>
          )}

          <section>
            <h3 className={styles.h}>Jouer un pli</h3>
            <p><b>Talon présent :</b> on joue librement.</p>
            <p><b>Talon épuisé :</b> fournir la couleur, monter si l’atout est demandé, couper si
              l’on ne peut pas fournir.</p>
            {!mondoubleau && <p><b>7 d’atout :</b> s’échange contre la retourne, à son tour de jeu.</p>}
          </section>

          <section>
            <h3 className={styles.h}>Annonces (quand vous avez la main)</h3>
            <dl className={styles.announces}>
              {announces.map(([name, pts]) => (
                <div key={name}><dt>{name}</dt><dd>{pts}</dd></div>
              ))}
              <div><dt>{chouine}</dt><dd className={styles.win}>gagne le coup</dd></div>
            </dl>
          </section>

          <section>
            <h3 className={styles.h}>Fin du coup et victoire</h3>
            <p>Cartes ramassées + annonces + 10 de der. Le plus haut total gagne le coup ;
              égalité = coup nul.</p>
            <p><b>Le premier à {target} coups gagne la partie.</b></p>
          </section>
        </div>

        <div className={styles.foot}>
          <a href="/regles" target="_blank" rel="noopener noreferrer" className={styles.link}>
            Règles complètes, avec exemples ↗
          </a>
          {online && <p className={styles.note}>La partie continue pendant la lecture : votre adversaire peut jouer.</p>}
        </div>
      </aside>
    </>
  );
}
