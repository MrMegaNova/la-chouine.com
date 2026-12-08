-- Réglages du site modifiables depuis l'administration (#364), d'abord l'encart
-- de la page d'accueil. Une ligne par réglage, valeur en JSON.
CREATE TABLE IF NOT EXISTS site_settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL
);

-- Clics sur l'encart, comptés par version du texte (aucune donnée personnelle).
CREATE TABLE IF NOT EXISTS banner_events (
  version INT NOT NULL,
  kind    TEXT NOT NULL CHECK (kind IN ('share', 'copy', 'close')),
  count   INT NOT NULL DEFAULT 0,
  PRIMARY KEY (version, kind)
);
