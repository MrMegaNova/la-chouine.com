-- Migration 015 : statistiques par joueur du tableau de bord (#346).
--
-- `end_reason` : comment s'est terminée une partie en ligne, pour compter les
-- abandons. 'normal' (score atteint), 'abandon' (bouton « Abandonner » ou
-- suppression du compte), 'timeout' (déconnexion non revenue, temps écoulé).
-- NULL pour les parties hors ligne et celles d'avant cette migration.

ALTER TABLE games
    ADD COLUMN end_reason VARCHAR(10)
               CHECK (end_reason IN ('normal', 'abandon', 'timeout'));

-- Les statistiques filtrent les parties par date de fin.
CREATE INDEX IF NOT EXISTS idx_games_ended_at ON games (ended_at);
