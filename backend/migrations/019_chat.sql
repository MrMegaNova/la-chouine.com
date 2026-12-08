-- Migration 019 : chat en partie en ligne (#360).
--
-- Messages échangés entre les deux joueurs d'une partie en ligne, filtrés par le
-- serveur (services/chatFilter.js). Les messages refusés sont gardés aussi
-- (`refused` non NULL) : jamais transmis, ils servent à l'administrateur pour
-- analyser un signalement. Conservation : 30 jours (purge horaire).

CREATE TABLE chat_messages (
    id           BIGSERIAL    PRIMARY KEY,
    -- Session temps réel de la partie (Redis) : les deux joueurs la partagent.
    session_id   TEXT         NOT NULL,
    sender_id    UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body         VARCHAR(200) NOT NULL,
    refused      VARCHAR(10)  CHECK (refused IN ('insult', 'link', 'contact')),
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_chat_messages_session ON chat_messages (session_id, created_at);
CREATE INDEX idx_chat_messages_sender ON chat_messages (sender_id, created_at);
CREATE INDEX idx_chat_messages_created ON chat_messages (created_at);

-- Le joueur peut désactiver le chat dans son profil (activé par défaut).
ALTER TABLE users
    ADD COLUMN chat_enabled BOOLEAN NOT NULL DEFAULT TRUE;
