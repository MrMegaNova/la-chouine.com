# la-chouine.com

Jeu de cartes français (la Chouine) en ligne, jouable contre l'IA ou en PvP classé.

**Deux variantes** : `classic` et `mondoubleau` (liste `VALID_VARIANTS` dans `backend/src/routes/games.js`). L'Elo est **séparé par variante** (`rating_classic`, `rating_mondoubleau`) : un classement ne se mélange jamais avec l'autre. Le minutage des coups classés vit dans `backend/src/game/turnClock.js` (fonction pure, `now` injecté → testable : base par coup + réserve commune, pause à la déconnexion, anti-stall).

## Stack

- **Frontend** : Vite 8, React 19, TypeScript 6, Zustand 5 (+ persist pour la session), React Router 7, SCSS, Vitest 4. Tests de composants en **React Testing Library + jsdom** (#129) : env Vitest par défaut = `node` (logique pure), un fichier de composant opte pour le DOM via `// @vitest-environment jsdom` en tête ; setup global `src/test/setup.ts` (matchers jest-dom + cleanup).
  - `frontend/src/game/engine.ts` — moteur de jeu (TS).
  - `frontend/src/store/` — stores Zustand (`gameStore`, `onlineStore`, `authStore`, `notificationStore`, `soundStore`).
  - `frontend/src/sound/` — effets sonores (#155) : bruitages Kenney (CC0) et sons générés ; déclenchés par `useGameSounds` dans `GameTable` (local et en ligne), coupables via `SoundToggle`.
  - `frontend/src/pages/Admin.tsx` — tableau de bord administrateur (#311), en onglets (`/admin/:tab`, #363) : chaque onglet a sa route API (`/api/admin/overview`, `/api/admin/stats/*`, `/api/admin/site`…) et ne charge que ses données ; `frontend/src/analytics/` — mesure d’audience.
- **Backend** : Node 24, Express 5, PostgreSQL (`pg`), Redis (`ioredis` 5), WebSocket (`ws`), JWT, bcryptjs 3, nodemailer 10, pino, `maxmind` (géolocalisation DB-IP, #311).
  - `backend/src/game/engine.js` — moteur de jeu (JS), **doit rester synchrone avec le moteur TS**.
  - `backend/src/game/session.js` — `GameSession` autoritatif ; `toJSON`/`fromJSON` pour Redis (#31).
  - `backend/src/realtime/wsServer.js` — serveur temps réel **multi-instance** (#31), modèle *stateless + sweep*.
  - `backend/src/realtime/` — `matchmakingStore` (file), `sessionStore` (sessions + verrou), `presenceStore` (présence + grâce), `bus` (pub/sub) : tout l'état temps-réel vit dans **Redis**. `matchmaking.js` garde la logique d'appariement **pure** (`pairTickets`).
  - `backend/src/redis/client.js` — client Redis injectable (`setClient` pour les tests).
  - `backend/migrations/NNN_*.sql` — migrations, appliquées par `node src/db/migrate.js` (lancé au démarrage du conteneur par `docker-entrypoint.sh`).
  - `backend/src/shutdown.js` — arrêt propre sur SIGTERM/SIGINT (#237).
  - `backend/src/services/tournaments.js` — tournois « arène » (#345) : barème (`pointsFor`, seul endroit à modifier), classement, clôture, rappels et annonces par email (à tous les joueurs, désactivables dans le profil, étalées par une file en base : `TOURNAMENT_ANNOUNCEMENTS_PER_HOUR`, 25 par défaut) réclamés par `UPDATE` conditionnel (une seule instance les traite), lancés par le sweep du serveur temps réel (`tournamentTick`, branché dans `server.js`). La file d'un tournoi vit dans `matchmakingStore` (`mm:z:t:{id}`).
  - Jouer en attendant (#367) : depuis l'écran de recherche, une partie contre l'ordinateur ne quitte pas la file (ticket marqué `away`). Un appariement avec un joueur occupé devient une **proposition** (`matchmakingStore` : `createProposal`/`claimProposal`, une seule résolution même entre instances) qu'il confirme dans les 30 s (`matchProposal`, `queue` `accept`/`decline`) ; refus, expiration (sweep) ou déconnexion remettent l'autre en file avec son ancienneté.
  - Chat en partie (#360) : message WS `chat` traité par `wsServer` (`handleChat`). Filtre **côté serveur** dans `services/chatFilter.js` (module pur, listes amendables par PR, réutilise celles de `usernameFilter`) ; anti-flood et interlocuteur dans `realtime/chatStore.js` (Redis) ; persistance dans `services/chat.js` (table `chat_messages`, messages refusés gardés pour l'admin, purge horaire après 30 jours). Ses tests WS vivent dans `wsMatchmaking.test.js` (pas d'index Redis libre).
  - Parcours des visiteurs (#368) : identifiant de visite en `sessionStorage` + temps visible par page (`frontend/src/analytics/journey.ts`, `POST /api/visits/leave`) ; actions clés déduites des transitions des stores (`analytics/gameEvents.ts`, `subscribe`, sans toucher à leur logique) et envoyées à `POST /api/visits/events`. **Liste fermée** côté serveur (`services/siteEvents.js` : nom inconnu ignoré, propriétés bornées) ; ajouter un événement = l'ajouter à `EVENTS` et à `Privacy.tsx`. Table `site_events`, purgée après 13 mois. Agrégats dans `services/journeys.js` → onglet Parcours (`/api/admin/stats/journeys`).
  - Encart de l'accueil (#364) : texte modifiable dans l'onglet Site du tableau de bord (`services/siteSettings.js`, table `site_settings`) ; chaque changement de texte crée une version (l'encart fermé réapparaît, clics comptés par version dans `banner_events`). Route publique `GET /api/site/banner`.
  - Signalements et sanctions (#360) : `services/moderation.js` (signalement dont la cible et la partie viennent du serveur via `chatStore.peerOf`, fiche d'analyse, décision, sanctions actives), routes `POST /api/reports` et `/api/admin/reports*`. Une suspension bloque la file, les tournois et les défis (`suspensionOf`, injectable dans `wsServer`) ; le jeu contre l'ordinateur reste ouvert. Les parties en ligne gardent leur `session_id` pour relier un signalement à sa partie.

## ⚠️ Pièges à connaître

1. **Double moteur.** Toute règle de jeu modifiée dans `engine.ts` doit l'être à l'identique dans `engine.js` (et inversement). Une divergence casse silencieusement le PvP. Attention : le moteur gère **deux variantes** (`classic` et `mondoubleau`), et `mondoubleau` a des branches propres (phase sans atout) — la parité doit couvrir ces branches, pas seulement la variante classique. Des **tests de parité** (#128) verrouillent ça : des fixtures JSON communes (`shared/engine-parity/fixtures.json` + `runner.js`) sont exécutées **par les deux suites** (vitest côté front, `node:test` côté back via `engineParity.test.js`) ; chaque moteur doit produire le même `expect`. Ajouter une règle = ajouter une fixture. → agent `engine-parity`.
2. **Tests backend en parallèle sur DB partagée.** `node --test tests/*.test.js` lance chaque fichier dans un process séparé sur la **même** base. Chaque fichier doit utiliser un **domaine email distinct** (`@<fichier>.invalid`, ex. `@gamesroute.invalid`) car le cleanup (`DELETE ... ILIKE '%@domaine'`) d'un fichier supprimerait sinon les lignes d'un autre → CI rouge intermittent. Supprimer les `games` **avant** les `users` (FK + contrainte `must_have_identity`). En prod, la suppression d'un utilisateur est gérée par le trigger `trg_pseudonymize_user_games` (migration `006`) qui pseudonymise ses sièges au lieu de violer la contrainte ; le cleanup des tests, lui, supprime explicitement dans le bon ordre. → agent `backend-test-runner`.
3. **Tests Redis : un Redis partagé en CI (#31).** Le code temps-réel parle à un vrai Redis (`REDIS_URL`, obligatoire). Les tests : **mock par défaut** (`ioredis-mock`, via `tests/helpers/redis.js` → `useMockRedis(db)`), **vrai Redis si `REDIS_TEST_REAL=1`** (la CI le fait). Comme les fichiers tournent en parallèle sur le **même** Redis, chaque fichier prend un **index de DB distinct** (1-15). **Les 15 index sont tous pris** : un nouveau fichier doit partager un index avec un fichier qui, comme lui, ne fait que lire (voir `invitations.test.js` et `adminDashboard.test.js` sur l'index 15) ; l'index 0 est réservé au test d'arrêt de bout en bout (`shutdown.test.js`) — l'analogue Redis des domaines email — et les canaux pub/sub sont préfixés par `RT_NS` (les canaux sont globaux, pas cloisonnés par DB). Toujours appeler `closeRedis()` dans un `after()` : une connexion ioredis ouverte empêche `node --test` de se terminer.

4. **Routes React et nginx (#271).** `frontend/nginx.conf` liste explicitement les routes de l'application : une URL inconnue répond 404 (référencement). **Toute nouvelle route React doit être ajoutée dans `nginx.conf`**, sinon elle répond 404 au chargement direct. Une page publique s'ajoute aussi à `PUBLIC_PAGES` (`frontend/src/seo/pages.ts`), qui alimente le pré-rendu (`scripts/prerender.mjs`), les balises et le sitemap ; un test vérifie la synchronisation des pages publiques avec nginx. Le pré-rendu tourne sans navigateur : le code exécuté au rendu d'une page publique ne doit pas accéder à `window` ou `document` hors d'un `useEffect`, sinon `npm run build` échoue.

## Commandes

```bash
# Backend
cd backend && npm test        # node --test (charge .env.test si présent)
cd backend && npm run lint    # eslint (config Node + plugin n) — bloquant en CI
cd backend && npm run dev

# Frontend
cd frontend && npm run build  # tsc && vite build (le tsc bloque sur erreurs de type)
cd frontend && npm run lint   # eslint (typescript-eslint + react-hooks v5) — bloquant en CI
cd frontend && npm test       # vitest run
cd frontend && npm run dev
```

ESLint (#127) : un job **Lint** bloquant tourne dans les jobs Backend et Frontend de la CI. ESLint 10 des deux côtés. `react-hooks` est en v7 (seule version compatible ESLint 10) mais **seules les règles canoniques** `rules-of-hooks` + `exhaustive-deps` sont activées ; les règles expérimentales de la v7 (`set-state-in-effect`, `immutability`) ne sont pas adoptées. `no-explicit-any` est en `warn` (échappatoires assumées : composant générique `BtnGroup`, payloads WS non typés).

## Workflow (issue → PR → release)

1. **Issue** en français (contexte, repro/attendu, critères d'acceptation). → agent `issue-author`.
2. **Branche** dédiée (`fix/...`, `feat/...`) — jamais de commit direct sur `main`.
3. **Commits** en français, terminés par la ligne `Co-Authored-By:` du modèle utilisé.
4. **PR** : corps en français + `Closes #NN` + footer `🤖 Generated with [Claude Code](https://claude.com/claude-code)`. Pour une épopée à checklist : référencer l'issue sans la fermer.
5. **Merge** `--delete-branch`, puis `gh run watch` jusqu'au vert.
6. **Release** : version stable (plus de prerelease depuis v0.13.0) via `gh release create vX.Y.Z --target main --latest` (changelog FR). La publication déclenche `release.yml`, qui construit et pousse les images GHCR (`vX.Y.Z` et `latest`). Le déploiement reste manuel (`docker compose pull backend frontend && docker compose up -d backend frontend`). La version dans `package.json` reste `1.0.0` — le versioning vit dans les tags Git. → agent `release-shepherd`.

## CI (GitHub Actions)

Sur push `main` ET pull_request : jobs **Backend** (lint + Postgres + vrai Redis + tests, `NODE_ENV=test`), **Frontend** (type-check + lint + vitest + build), **npm-audit** (bloquant sur les dépendances de production seulement, `--omit=dev` ; audit complet en informatif : avertissement dans le résumé du run, sans échec).

## Sous-agents (`.claude/agents/`)

- `feature-dev` — prend une issue, la développe sur une branche, ouvre la PR.
- `pr-reviewer` — relit + teste une PR (parité moteurs, isolation tests, sécu).
- `engine-parity` — vérifie la synchro `engine.ts` ↔ `engine.js`.
- `backend-test-runner` — lance/diagnostique `node --test` (isolation DB).
- `issue-author` — rédige une issue FR au style du repo.
- `release-shepherd` — PR → merge → CI → release.

## Sécurité

Invariants déjà en place — **à ne pas régresser** :

- **Révocation JWT par `token_version`** : la colonne est incrémentée à chaque changement/réinitialisation de mot de passe, ce qui invalide tous les JWT émis avant (#117). Toute nouvelle route sensible doit vérifier `token_version`. Les WebSockets déjà ouverts sont revérifiés à chaque battement (30 s) et fermés en `4004` (#232).
- **Tokens verify/reset stockés hashés**, jamais en clair (#122).
- **`POST /api/games` ne fait pas confiance au client** pour l'Elo ni l'historique : le serveur recalcule (#116). Ne jamais réintroduire de score fourni par le client.
- **Rate-limit des messages WebSocket** (anti-flood, #124) et **taille maximale d'un message** (`maxPayload` 16 Kio, #305) et **anti-brute-force login + honeypot inscription + cooldown forgot-password** (#86, #121).
- **Données personnelles (#311)** : toute nouvelle collecte doit figurer sur la page `/confidentialite` (`frontend/src/pages/Privacy.tsx`). Les IP des visites sont effacées après 30 jours (`purgeOldIps`, horaire) ; le tableau de bord `/api/admin/*` exige `users.is_admin`, relu en base à chaque requête.
- **Connexion Google / Facebook / Apple** (`backend/src/routes/oauth.js`, `services/oauth.js`) : le JWT ne passe jamais dans une URL (code de connexion à usage unique, en Redis) ; chaque étape est liée au navigateur par le cookie HttpOnly `chouine_oauth` (contre la connexion forcée). Rattachement à un compte existant par l'adresse email **seulement** si le fournisseur la garantit (Google, Apple ; jamais Facebook) ; un compte jamais activé ainsi rattaché perd son mot de passe et ses sessions. `users.password_hash` peut être NULL : tout code qui le compare doit le prévoir.
- **Redaction des secrets dans les logs** (`backend/src/logger.js`, pino) : ne jamais logger token, mot de passe ou en-tête d'auth.

Acquis à ne pas casser : en-têtes de sécurité et CSP sur le HTML nginx (`frontend/security-headers.conf`, #118, à réinclure dans chaque `location` qui pose un `add_header`), ticket éphémère pour ouvrir le WebSocket au lieu du JWT dans l'URL (#120 ; `?token=` n'est accepté que hors production), amitié vérifiée avant de révéler un statut via les défis (#123).

Risques connus et acceptés : le JWT reste en `localStorage` (#119, atténué par la CSP et la révocation) ; pas de captcha (#104, non retenu). Différés : TLS PostgreSQL sans vérification du certificat (#230, base sur le même hôte), garde-fous anti-abus en mémoire du processus (#229, sans effet tant qu'il n'y a qu'une instance).

## Dépendances

Dependabot est actif (npm ×2, docker ×3, github-actions). Les minors/patches passent normalement (PR groupées « minors-patches »). Les **majeures se traitent une par une**, avec lecture des notes de version : ne pas merger une majeure Dependabot sans vérification. `eslint-plugin-react-hooks` : ne jamais activer son preset `recommended` (règles expérimentales, voir plus haut) ; `@eslint/js` doit suivre la majeure d'ESLint. TypeScript 7 attend que `typescript-eslint` le prenne en charge (#248). ioredis 6 attend qu'`ioredis-mock` le prenne en charge (stipsan/ioredis-mock#1500, mock incompatible même forcé) : Dependabot l'ignore (#333) ; à la reprise, garder `protocol: 2` (RESP2) dans `src/redis/client.js` et `tests/helpers/redis.js`.

## Prod

Client → Traefik (forward headers) → nginx (conteneur frontend : SPA + proxy `/api` et `/ws`) → backend Express. `trust proxy` = 2 (chaîne à 2 proxies).

Le backend dépend de **PostgreSQL** (persistance) et de **Redis** (état temps-réel PvP, #31) — tous deux services `docker-compose` (`redis:8-alpine`). Redis est obligatoire : sans `REDIS_URL` joignable, le backend refuse de démarrer. Le modèle *stateless + sweep* rend le PvP **scalable horizontalement** (N instances backend) et les parties **survivent à un redéploiement**.
