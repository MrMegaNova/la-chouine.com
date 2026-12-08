// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChatPanel } from './ChatPanel';
import type { ChatMessage } from '@/store/onlineStore';

// Panneau de chat de la partie en ligne (#360).

const msgs: ChatMessage[] = [
  { id: '1', mine: false, text: 'Salut, bonne chance', at: 1 },
  { id: '2', mine: true, text: 'À toi de jouer', at: 2 },
];

function setup(over: Partial<Parameters<typeof ChatPanel>[0]> = {}) {
  const props = { messages: msgs, notice: null, opponent: 'Bob', onSend: vi.fn(), onClose: vi.fn(), ...over };
  render(<ChatPanel {...props} />);
  return props;
}

describe('<ChatPanel>', () => {
  it('affiche les messages, envoie la saisie puis la vide, et les réponses rapides', async () => {
    const user = userEvent.setup();
    const p = setup();
    expect(screen.getByText('Salut, bonne chance')).toBeInTheDocument();
    const input = screen.getByLabelText('Votre message');
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute('maxLength', '200');

    await user.type(input, 'Bien vu{Enter}');
    expect(p.onSend).toHaveBeenCalledWith('Bien vu');
    expect(input).toHaveValue('');

    await user.click(screen.getByRole('button', { name: 'Une revanche ?' }));
    expect(p.onSend).toHaveBeenLastCalledWith('Une revanche ?');
  });

  it('« Masquer » cache les messages de l’adversaire, pas les siens', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByRole('button', { name: 'Masquer' }));
    expect(screen.queryByText('Salut, bonne chance')).not.toBeInTheDocument();
    expect(screen.getByText('À toi de jouer')).toBeInTheDocument();
    expect(screen.getByText(/Messages de Bob masqués/)).toBeInTheDocument();
  });

  it('montre le refus du serveur et se ferme avec Échap', async () => {
    const user = userEvent.setup();
    const p = setup({ notice: 'Message refusé : les liens sont interdits.' });
    expect(screen.getByRole('status')).toHaveTextContent('liens sont interdits');
    await user.keyboard('{Escape}');
    expect(p.onClose).toHaveBeenCalled();
  });
});

describe('<ChatPanel> — signalement (#360)', () => {
  it('« Signaler » ouvre la fenêtre ; Échap la ferme sans fermer le panneau', async () => {
    const user = userEvent.setup();
    const p = setup({ onReport: vi.fn(async () => null) });
    await user.click(screen.getByRole('button', { name: 'Signaler' }));
    expect(screen.getByRole('dialog', { name: 'Signaler Bob' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(p.onClose).not.toHaveBeenCalled();
  });

  it('envoie motif et précisions, masque ses messages, remercie', async () => {
    const user = userEvent.setup();
    const onReport = vi.fn(async () => null);
    setup({ onReport });
    await user.click(screen.getByRole('button', { name: 'Signaler' }));
    await user.click(screen.getByLabelText('Harcèlement, menaces'));
    await user.type(screen.getByLabelText('Précisions (facultatif)'), 'Menaces répétées');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Envoyer' }));
    expect(onReport).toHaveBeenCalledWith('harcelement', 'Menaces répétées');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Signalé' })).toBeDisabled();
    expect(screen.getByText(/signalement a été transmis/)).toBeInTheDocument();
    expect(screen.queryByText('Salut, bonne chance')).not.toBeInTheDocument();
  });

  it('erreur du serveur affichée dans la fenêtre', async () => {
    const user = userEvent.setup();
    setup({ onReport: vi.fn(async () => 'Vous avez déjà signalé cette partie.') });
    await user.click(screen.getByRole('button', { name: 'Signaler' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Envoyer' }));
    expect(screen.getByRole('alert')).toHaveTextContent('déjà signalé');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
