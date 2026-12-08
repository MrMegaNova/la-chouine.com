-- Migration 020 : signalements et sanctions (#360).
--
-- Un joueur signale son adversaire pendant la partie ou juste après ; le
-- serveur établit qui est signalé et pour quelle partie (session temps réel),
-- jamais le client. L'administrateur analyse le signalement (messages de la
-- partie, refusés compris, et comportement du joueur), puis décide : avertir,
-- couper le chat, suspendre le compte (jeu en ligne) ou classer sans suite.

-- Lien partie ↔ session temps réel : retrouve la partie d'un signalement.
ALTER TABLE games ADD COLUMN session_id TEXT;
CREATE INDEX idx_games_session ON games (session_id) WHERE session_id IS NOT NULL;

CREATE TABLE reports (
    id          BIGSERIAL    PRIMARY KEY,
    reporter_id UUID         REFERENCES users(id) ON DELETE SET NULL,
    reported_id UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_id  TEXT         NOT NULL,
    reason      VARCHAR(12)  NOT NULL
                CHECK (reason IN ('insultes', 'harcelement', 'triche', 'abandon', 'autre')),
    comment     VARCHAR(500),
    status      VARCHAR(6)   NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    decision    VARCHAR(8)   CHECK (decision IN ('warning', 'mute', 'suspend', 'dismiss')),
    decided_by  UUID         REFERENCES users(id) ON DELETE SET NULL,
    decided_at  TIMESTAMPTZ,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    -- Une partie ne se signale qu'une fois par joueur.
    UNIQUE (reporter_id, session_id)
);
CREATE INDEX idx_reports_status ON reports (status, created_at);
CREATE INDEX idx_reports_reported ON reports (reported_id);
CREATE INDEX idx_reports_session ON reports (session_id);

CREATE TABLE sanctions (
    id         BIGSERIAL    PRIMARY KEY,
    user_id    UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind       VARCHAR(8)   NOT NULL CHECK (kind IN ('warning', 'mute', 'suspend')),
    -- Fin d'un chat coupé ou d'une suspension ; NULL : définitif (sans objet
    -- pour un avertissement).
    ends_at    TIMESTAMPTZ,
    message    VARCHAR(500),
    report_id  BIGINT       REFERENCES reports(id) ON DELETE SET NULL,
    created_by UUID         REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    revoked_at TIMESTAMPTZ,
    -- Le joueur a lu la notification de la sanction.
    seen_at    TIMESTAMPTZ
);
CREATE INDEX idx_sanctions_user ON sanctions (user_id, created_at);
