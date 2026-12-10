-- Migration 022 : parcours des visiteurs (#368).
--
-- `visits.visit_id` : identifiant aléatoire de la visite, tiré par le navigateur
-- et gardé dans `sessionStorage` (pas de cookie, oublié à la fermeture de
-- l'onglet). `seq` : rang de la page dans la visite. `duration_ms` : temps
-- passé sur la page, page visible, envoyé quand le visiteur la quitte.
--
-- `site_events` : actions clés (partie lancée, finie, abandonnée, file
-- d'attente, inscription…), d'une liste fermée validée par le serveur
-- (`services/siteEvents.js`). Pas d'IP ; effacées au bout de 13 mois.

ALTER TABLE visits
    ADD COLUMN visit_id    CHAR(16),
    ADD COLUMN seq         SMALLINT,
    ADD COLUMN duration_ms INTEGER;

CREATE INDEX idx_visits_visit ON visits (visit_id, seq) WHERE visit_id IS NOT NULL;

CREATE TABLE site_events (
    id          BIGSERIAL    PRIMARY KEY,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    visit_id    CHAR(16),
    visitor_key CHAR(32)     NOT NULL,
    name        VARCHAR(30)  NOT NULL,
    props       JSONB        NOT NULL DEFAULT '{}',
    path        VARCHAR(200),
    device      VARCHAR(10)  NOT NULL CHECK (device IN ('mobile', 'tablet', 'desktop')),
    user_id     UUID         REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX idx_site_events_created_at ON site_events (created_at);
CREATE INDEX idx_site_events_name ON site_events (name, created_at);
CREATE INDEX idx_site_events_visit ON site_events (visit_id) WHERE visit_id IS NOT NULL;
