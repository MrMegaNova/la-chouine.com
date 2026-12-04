-- Migration 016 : tournois en ligne réguliers, format « arène » (#345).
--
-- Un tournoi a une variante, un début et une durée. Pendant ce temps, les
-- inscrits entrent dans une file propre au tournoi et enchaînent les parties ;
-- chaque partie rapporte des points (barème : services/tournaments.js). Le
-- statut « en cours » se déduit de l'heure : seules la clôture et l'annulation
-- sont enregistrées, ce qui rend le démarrage sans effet de bord.

CREATE TABLE tournaments (
    id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    title            VARCHAR(80) NOT NULL,
    variant          VARCHAR(20) NOT NULL CHECK (variant IN ('classic', 'mondoubleau')),
    starts_at        TIMESTAMPTZ NOT NULL,
    duration_min     SMALLINT    NOT NULL CHECK (duration_min BETWEEN 15 AND 300),
    -- Tournoi hebdomadaire : sa clôture programme le suivant, 7 jours plus tard.
    weekly           BOOLEAN     NOT NULL DEFAULT FALSE,
    status           VARCHAR(10) NOT NULL DEFAULT 'scheduled'
                     CHECK (status IN ('scheduled', 'finished', 'cancelled')),
    reminder_sent_at TIMESTAMPTZ,
    finished_at      TIMESTAMPTZ,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_tournaments_starts_at ON tournaments (starts_at);

CREATE TABLE tournament_players (
    tournament_id UUID        NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
    user_id       UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    points        SMALLINT    NOT NULL DEFAULT 0,
    games         SMALLINT    NOT NULL DEFAULT 0,
    wins          SMALLINT    NOT NULL DEFAULT 0,
    chouines      SMALLINT    NOT NULL DEFAULT 0,
    joined_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (tournament_id, user_id)
);

CREATE INDEX idx_tournament_players_user ON tournament_players (user_id);

-- Partie jouée dans un tournoi.
ALTER TABLE games
    ADD COLUMN tournament_id UUID REFERENCES tournaments(id) ON DELETE SET NULL;

-- Rappel par email avant un tournoi auquel on est inscrit (désactivable).
ALTER TABLE users
    ADD COLUMN tournament_emails BOOLEAN NOT NULL DEFAULT TRUE;
