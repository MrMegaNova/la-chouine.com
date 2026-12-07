-- Migration 017 : annonce par email de chaque nouveau tournoi.
--
-- Les joueurs reçoivent par défaut un email dès qu'un tournoi est publié (créé
-- depuis l'administration ou programmé par la clôture d'un hebdomadaire). Ils
-- peuvent le désactiver dans leur profil, à part des rappels (tournament_emails).

ALTER TABLE users
    ADD COLUMN tournament_announcements BOOLEAN NOT NULL DEFAULT TRUE;

-- Annonce réclamée par un UPDATE conditionnel : une seule instance l'envoie.
ALTER TABLE tournaments
    ADD COLUMN announced_at TIMESTAMPTZ;

-- Les tournois publiés avant cette migration ne sont pas annoncés : le
-- déploiement n'envoie pas d'email en rafale.
UPDATE tournaments SET announced_at = NOW();
