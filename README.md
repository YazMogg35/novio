<p align="center">
  <img src="apps/web/public/logo-mark.png" alt="Novio" width="96">
</p>

<h1 align="center">Novio</h1>

<p align="center">
  Vos notes, sur votre serveur. Un espace de travail à la Notion, que vous hébergez vous-même.
</p>

---

Novio réunit au même endroit vos notes, vos documents, vos bases de données, votre journal et vos
comptes rendus de réunion. Tout est stocké sur **votre** serveur : vous gardez la maîtrise de vos
données, et l'application fonctionne sur ordinateur, sur téléphone et même hors ligne.

![La bibliothèque de pages](docs/images/bibliotheque.png)

## Fonctionnalités

### Écrire et organiser

- **Un éditeur de pages agréable** : titres, listes, cases à cocher, tableaux, images, fichiers, encadrés,
  code… Tapez `/` pour insérer un bloc, `@` pour citer une autre page.
- **Une arborescence libre** : pages, sous-pages et dossiers, à ranger par glisser-déposer.
- **Tableaux blancs** : dessinez schémas et croquis à plusieurs, en temps réel, y compris hors ligne
  et sur mobile ; import et export au format Excalidraw.
- **Schémas draw.io** dans les pages : organigrammes, réseaux, architectures, avec toutes les formes de
  draw.io ; importez vos fichiers `.drawio`, retrouvez leurs textes par la recherche.
- **Une bibliothèque** pour tout retrouver : pages récentes, favoris, pages partagées, pages privées et
  notes de réunion, avec qui les a créées et quand elles ont été modifiées.
- **Recherche instantanée** dans les titres et le contenu (`Ctrl+K`), même sans les accents.
- **Tags, favoris, collections** et **onglets** pour garder plusieurs pages ouvertes, ou deux côte à côte.
- **Journal quotidien** : une page par jour, avec un modèle si vous le souhaitez.
- **Modèles de pages**, historique des versions (pour revenir en arrière), corbeille.

### Bases de données

- Tableaux de suivi (projets, tâches, contacts…) avec des colonnes typées : texte, nombre, choix,
  dates, cases à cocher, liens, personnes…
- Trois façons de les voir : **tableau**, **kanban** et **calendrier**, avec filtres et tris.
- Chaque ligne est aussi une page, pour y écrire tous les détails.

### Travailler à plusieurs

- **Édition en temps réel** à plusieurs, avec les curseurs de chacun, et des **commentaires**.
- **Partage** avec les membres de votre espace, avec une personne précise, ou par un lien public en
  lecture seule.
- **Mentions** et **notifications** (dans l'application et par e-mail).

### Intelligence artificielle (facultatif)

- **Aide à la rédaction** dans l'éditeur : améliorer, corriger, raccourcir, traduire, changer le ton,
  résumer, continuer un texte…
- **« Demander à mes notes »** : posez une question, l'IA répond à partir de vos pages et cite ses
  sources. Les discussions sont enregistrées.
- **Réunions** : enregistrez une réunion (y compris une visio) depuis le navigateur ; Novio en fait la
  transcription et un compte rendu avec les décisions et les tâches.
- **Le fournisseur de votre choix** : Claude, OpenAI, Mistral, un service européen comme Scaleway, ou un
  modèle installé chez vous. Vous gardez la main sur les coûts.
- **Connecteur pour Claude et ChatGPT** : utilisez votre abonnement Claude ou ChatGPT pour chercher,
  lire et compléter vos notes directement depuis leur application.

![Demander à mes notes, avec la page citée ouverte à côté](docs/images/demander-a-mes-notes.png)

### Partout, même hors ligne

- **Application installable** sur ordinateur et téléphone, depuis le navigateur.
- **Hors ligne** : vos pages récentes et favorites restent lisibles et modifiables sans réseau ; tout se
  synchronise au retour de la connexion.
- **Application mobile** iOS et Android (code source dans [`apps/mobile`](apps/mobile)).

### Vos données, en sécurité

- **Import** depuis Notion et Obsidian, **export** en Markdown à tout moment.
- **Sauvegardes automatiques** chaque nuit, faciles à restaurer.
- **Connexion sécurisée** : double authentification, clés d'accès (Face ID, Touch ID, Windows Hello),
  connexion d'entreprise (SSO), liste des appareils connectés.
- **Interface en français et en anglais**, thème clair ou sombre.

## Installation

Il vous faut un serveur avec **Docker**. Novio tourne dans un seul conteneur, accompagné d'une base
PostgreSQL et de Redis. L'image est publiée sur `ghcr.io/yazmogg35/novio`.

### 1. Préparer la configuration

Dans un dossier vide, créez un fichier `.env` (remplacez l'adresse par la vôtre et générez vos secrets) :

```bash
cat > .env <<ENV
PUBLIC_URL=https://notes.example.com
POSTGRES_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -base64 48)
MASTER_KEY=$(openssl rand -base64 32)
ENV
```

> Gardez une copie de ce fichier en lieu sûr (gestionnaire de mots de passe) : `MASTER_KEY` est
> nécessaire pour relire vos données chiffrées après une restauration.

### 2a. Avec Docker Compose (recommandé)

Créez un fichier `docker-compose.yml` à côté du `.env` :

```yaml
services:
  novio:
    image: ghcr.io/yazmogg35/novio:1.0
    restart: unless-stopped
    env_file: .env
    environment:
      DATABASE_URL: postgres://novio:${POSTGRES_PASSWORD}@novio-postgres:5432/novio
      REDIS_URL: redis://novio-redis:6379
    ports:
      - '8080:8080'
    volumes:
      - files:/data/files
      - ./backups:/backups
    depends_on:
      novio-postgres:
        condition: service_healthy
      novio-redis:
        condition: service_healthy

  novio-postgres:
    image: pgvector/pgvector:pg16
    restart: unless-stopped
    environment:
      POSTGRES_USER: novio
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: novio
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -U novio -d novio']
      interval: 10s
      retries: 10

  novio-redis:
    image: redis:7-alpine
    restart: unless-stopped
    command: ['redis-server', '--appendonly', 'yes', '--maxmemory-policy', 'noeviction']
    volumes:
      - redisdata:/data
    healthcheck:
      test: ['CMD', 'redis-cli', 'ping']
      interval: 10s
      retries: 10

volumes:
  pgdata:
  redisdata:
  files:
```

Puis lancez :

```bash
docker compose up -d
```

> Derrière un reverse proxy (Nginx Proxy Manager, Traefik…) branché sur un réseau Docker partagé,
> ne mettez que le service `novio` sur ce réseau : la base et Redis restent sur le réseau privé de la
> stack. Le proxy pointe vers le conteneur `novio`, port `8080`. Si l'adresse du proxy n'est pas dans
> une plage privée (10.x, 172.16 à 172.31, 192.168.x), indiquez-la dans `TRUSTED_PROXIES` (ex.
> `198.51.100.0/24`) : sinon les appareils connectés affichent l'IP du proxy au lieu de celle du client.

### 2b. Avec des commandes `docker`

```bash
set -a; . ./.env; set +a
docker network create novio

docker run -d --name novio-postgres --network novio --restart unless-stopped \
  -e POSTGRES_USER=novio -e POSTGRES_PASSWORD="$POSTGRES_PASSWORD" -e POSTGRES_DB=novio \
  -v novio-pgdata:/var/lib/postgresql/data \
  pgvector/pgvector:pg16

docker run -d --name novio-redis --network novio --restart unless-stopped \
  -v novio-redisdata:/data \
  redis:7-alpine redis-server --appendonly yes --maxmemory-policy noeviction

docker run -d --name novio --network novio --restart unless-stopped \
  -p 8080:8080 \
  --env-file .env \
  -e DATABASE_URL="postgres://novio:$POSTGRES_PASSWORD@novio-postgres:5432/novio" \
  -e REDIS_URL="redis://novio-redis:6379" \
  -v novio-files:/data/files \
  -v "$PWD/backups:/backups" \
  ghcr.io/yazmogg35/novio:1.0
```

### 3. Premiers pas

Ouvrez votre adresse (ici `http://<votre-serveur>:8080`, ou votre domaine derrière un reverse proxy
en HTTPS) : **le premier compte créé devient administrateur**. Invitez ensuite vos collègues depuis
_Paramètres › Membres_, et activez l'IA si vous le souhaitez dans _Paramètres › Intelligence artificielle_.

Pour mettre à jour : changez la version de l'image (`novio:1.0` → `novio:1.1`), puis
`docker compose pull && docker compose up -d`.

## Liens

Pages publiques de l'application mobile : [accueil](docs/index.html),
[assistance](docs/index.html#assistance) et
[politique de confidentialité](docs/index.html#confidentialite). Une question ou un problème : ouvrez un
[ticket](https://github.com/YazMogg35/novio/issues).
