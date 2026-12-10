import { useState } from 'react';
import { secondsUntil, useSecondsLeft } from '@/hooks/useSecondsLeft';
import type { MatchProposal } from '@/store/onlineStore';

const variantLabel = (v: string) => (v === 'mondoubleau' ? 'Mondoubleau' : 'classique');

// Adversaire trouvé pendant une partie contre l'ordinateur (#367) : le joueur
// rejoint la partie en ligne ou finit sa partie, avant l'échéance.
export function MatchProposalAlert({ proposal, playingAI, onAccept, onDecline }: {
  proposal: MatchProposal;
  playingAI: boolean;
  onAccept: () => void;
  onDecline: () => void;
}) {
  const left = useSecondsLeft(proposal.deadline) ?? 0;
  const [total] = useState(() => Math.max(1, secondsUntil(proposal.deadline) ?? 1));
  const ratio = Math.min(1, left / total);

  return (
    <div
      role="alertdialog"
      aria-labelledby="proposal-title"
      aria-describedby="proposal-text"
      style={{
        position: 'fixed', top: 14, left: '50%', transform: 'translateX(-50%)', zIndex: 85,
        width: 'min(420px, calc(100vw - 28px))', boxSizing: 'border-box',
        padding: 16, borderRadius: 16, border: '1px solid var(--gold)', background: '#102a20',
        boxShadow: '0 18px 40px -18px rgba(0,0,0,.8)', color: 'var(--cream)',
        display: 'flex', flexDirection: 'column', gap: 10,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10 }}>
        <h2 id="proposal-title" style={{ fontFamily: 'var(--serif)', fontSize: 21, margin: 0 }}>
          Un adversaire est prêt&nbsp;!
        </h2>
        <span aria-label={`${left} secondes pour répondre`} style={{ fontWeight: 700, color: 'var(--gold-soft)' }}>
          {left}&nbsp;s
        </span>
      </div>
      <p id="proposal-text" style={{ margin: 0, fontSize: 15, lineHeight: 1.45 }}>
        {proposal.opponent} · {proposal.rated ? 'partie classée' : 'partie amicale'}, variante {variantLabel(proposal.variant)}.
        {playingAI && ' Votre partie contre l’ordinateur sera abandonnée, sans effet sur votre classement.'}
      </p>
      <div aria-hidden="true" style={{ height: 4, borderRadius: 2, background: 'rgba(201,161,74,.25)' }}>
        <div style={{ width: `${ratio * 100}%`, height: 4, borderRadius: 2, background: 'var(--gold)', transition: 'width .5s linear' }} />
      </div>
      {proposal.accepted ? (
        <p role="status" style={{ margin: 0, fontSize: 15 }}>Connexion à la partie…</p>
      ) : (
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn btn--gold btn--tap" style={{ flex: 1.4 }} onClick={onAccept}>Rejoindre</button>
          <button className="btn btn--ghost btn--tap" style={{ flex: 1 }} onClick={onDecline}>
            {playingAI ? 'Finir ma partie' : 'Refuser'}
          </button>
        </div>
      )}
    </div>
  );
}
