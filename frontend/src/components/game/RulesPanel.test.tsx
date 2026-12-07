// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RulesPanel } from './RulesPanel';

// Aide-mémoire des règles consultable pendant la partie : contenu adapté à la
// variante, au nombre de joueurs et au nombre de coups à gagner.

const base = { variant: 'classic' as const, playerCount: 2, target: 3, online: false, onClose: () => {} };

describe('<RulesPanel>', () => {
  it('classique à 2 : annonces à deux, 7 d’atout, victoire en 3 coups, lien vers les règles complètes', () => {
    render(<RulesPanel {...base} />);
    expect(screen.getByText('Classique · 2 joueurs')).toBeInTheDocument();
    expect(screen.getByText('Quarteron (A + R + D + V)')).toBeInTheDocument();
    expect(screen.getByText('Chouine (A + 10 + R + D + V)')).toBeInTheDocument();
    expect(screen.getByText(/s’échange contre la retourne/)).toBeInTheDocument();
    expect(screen.getByText('Le premier à 3 coups gagne la partie.')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /Règles complètes/ });
    expect(link).toHaveAttribute('href', '/regles');
    expect(link).toHaveAttribute('target', '_blank');
    expect(screen.queryByText(/votre adversaire peut jouer/)).not.toBeInTheDocument();
  });

  it('Mondoubleau à 3 en 5 coups : atout par annonce, pas de retourne, annonces à plusieurs', () => {
    render(<RulesPanel {...base} variant="mondoubleau" playerCount={3} target={5} />);
    expect(screen.getByText('Mondoubleau · 3 joueurs')).toBeInTheDocument();
    expect(screen.getByText(/Pas de retourne/)).toHaveTextContent('annonce un mariage.');
    expect(screen.queryByText(/s’échange contre la retourne/)).not.toBeInTheDocument();
    expect(screen.getByText('Trente (3 brisques)')).toBeInTheDocument();
    expect(screen.getByText('Chouine (R + D + V)')).toBeInTheDocument();
    expect(screen.queryByText('Quarteron (A + R + D + V)')).not.toBeInTheDocument();
    expect(screen.getByText('Le premier à 5 coups gagne la partie.')).toBeInTheDocument();
  });

  it('en ligne : rappelle que la partie continue ; se ferme par la croix ou Échap', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<RulesPanel {...base} online onClose={onClose} />);
    expect(screen.getByText(/votre adversaire peut jouer/)).toBeInTheDocument();
    const close = screen.getByRole('button', { name: 'Fermer l’aide-mémoire' });
    expect(close).toHaveFocus();
    await user.click(close);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
