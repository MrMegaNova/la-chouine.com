-- Migration 018 : annonces de tournoi étalées dans le temps.
--
-- Le serveur SMTP limite le nombre d'emails par heure. À la publication d'un
-- tournoi, une ligne par destinataire entre dans cette file ; la tâche
-- périodique en envoie au plus TOURNAMENT_ANNOUNCEMENTS_PER_HOUR sur une heure
-- glissante (25 par défaut). sent_at est posé à la prise en charge : la ligne
-- compte alors dans le quota. Un envoi échoué revient en file, à partir de
-- send_after (un quart d'heure plus tard), jusqu'à trois tentatives.

CREATE TABLE tournament_announcement_outbox (
    tournament_id UUID        NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
    user_id       UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    send_after    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at       TIMESTAMPTZ,
    attempts      SMALLINT    NOT NULL DEFAULT 0,
    PRIMARY KEY (tournament_id, user_id)
);

CREATE INDEX idx_announcement_outbox_pending ON tournament_announcement_outbox (send_after) WHERE sent_at IS NULL;
CREATE INDEX idx_announcement_outbox_sent ON tournament_announcement_outbox (sent_at) WHERE sent_at IS NOT NULL;
