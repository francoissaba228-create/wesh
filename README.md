# Wesh

Application d'animés avec communauté : catalogue réel, salons de visionnage synchronisés, chat en direct, comptes, profils et forfaits gratuit / premium. Fonctionne dans le navigateur d'un téléphone ou d'un ordinateur, et peut s'installer comme une app.

Aucun paquet à installer : il faut seulement Node.js 18 ou plus.

## Ce que fait l'application

- **Catalogue** : tous les animés via l'API gratuite AniList (affiches, résumés, genres, prochain épisode), recherche, filtres par genre, pagination.
- **Où regarder** : liens vers les plateformes de streaming officielles. Wesh ne diffuse aucun épisode : chacun regarde sur sa plateforme, et le salon synchronise un minuteur partagé (décompte de 10 secondes, pause pour tous).
- **Comptes** : pseudo et mot de passe, sessions de 30 jours, accueil, profil, "Ma liste".
- **Communauté** : trois salons de discussion (général, spoilers, théories), chat dans chaque salon de visionnage.
- **Forfaits** :

| | Gratuit | Premium |
|---|---|---|
| Salons créés par semaine | 3 | illimité |
| Personnes par salon | 5 | 50 |
| Animés dans ma liste | 20 | 500 |

- **Administration** : le premium est activé à la main depuis la page "Administration" (le paiement en ligne n'est pas encore branché).

## Lancer sur un ordinateur

```
node server.js
```

Puis ouvre http://localhost:3000. Le premier compte créé est administrateur (sauf si `WESH_ADMINS` est défini).

## Mettre en ligne depuis un téléphone

Ces étapes n'ont pas été essayées sur chaque service : les noms exacts des boutons peuvent différer un peu.

1. **GitHub** : crée un compte sur github.com, puis un nouveau dépôt. Choisis d'ajouter des fichiers (« uploading an existing file ») et envoie d'un coup tous les fichiers de ce dossier : `server.js`, `index.html`, `app.js`, `style.css`, `icon.svg`, `manifest.webmanifest`, `package.json`. Ils doivent tous être à la racine du dépôt, sans sous-dossier.
2. **Base de données gratuite** : crée un compte sur upstash.com, puis une base Redis. Note deux valeurs, `UPSTASH_REDIS_REST_URL` et `UPSTASH_REDIS_REST_TOKEN`. Sans cette base, les comptes sont perdus à chaque mise en veille de l'hébergeur gratuit.
3. **Hébergeur** : sur render.com, crée un « Web Service » relié à ton dépôt GitHub, avec l'offre gratuite. Commande de démarrage : `node server.js`.
4. **Variables d'environnement** à ajouter dans Render :
   - `UPSTASH_REDIS_REST_URL` et `UPSTASH_REDIS_REST_TOKEN` (étape 2)
   - `WESH_ADMINS` : ton pseudo (il sera administrateur)
5. Ouvre l'adresse que Render te donne et crée ton compte avec ce pseudo. Partage ensuite l'adresse à tes amis.

À savoir sur l'offre gratuite de Render : le service s'endort après 15 minutes sans visite, et le premier réveil prend environ une minute. Les salons ouverts disparaissent à ce moment-là, mais les comptes, la liste et la communauté restent grâce à la base externe.

## Variables d'environnement

| Nom | Rôle |
|---|---|
| `PORT` | Port d'écoute (fourni par l'hébergeur). |
| `WESH_ADMINS` | Pseudos administrateurs, séparés par des virgules. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Base externe. Sans elles, les données vont dans `data/db.json`. |
| `DATA_DIR` | Dossier du fichier local (par défaut `./data`). |
| `ANILIST_URL` | Adresse de l'API du catalogue (par défaut AniList). |

## Sécurité

Mots de passe hachés (scrypt), cookie de session HttpOnly, protection contre les requêtes venues d'autres sites, limites de débit (connexion, création de compte, messages), en-têtes de sécurité, seuls cinq fichiers publics servis.

## Limites actuelles

- Pas de réinitialisation du mot de passe, ni d'e-mail : un mot de passe oublié ne se récupère pas.
- Le paiement par mobile money n'est pas branché : le premium s'active à la main.
- Toute la base tient dans un seul enregistrement : adapté aux premières centaines de membres, pas au-delà.
- Pas de modération (signalement, bannissement) ni de rôles dans les communautés.
- Les salons de visionnage sont en mémoire : ils disparaissent quand le serveur redémarre.

## Organisation des fichiers

- `server.js` : serveur (API, comptes, forfaits, temps réel, base de données).
- `index.html`, `app.js`, `style.css`, `icon.svg`, `manifest.webmanifest` : interface.
- `package.json`, `render.yaml` : configuration d'hébergement.

## Catalogue indépendant : étape 1 (stockage, sauvegarde, restauration)

- Le catalogue (séries, fiches, épisodes vérifiés, sources vidéo, fournisseurs) a sa propre base, séparée des comptes :
  `catalog.json` en local, ou des tables Redis `wesh_c_*` avec Upstash. Aucune donnée existante n'est modifiée.
- Une fiche n'est pas une preuve que des vidéos existent. Le nombre d'épisodes annoncé n'est jamais transformé en liste d'épisodes.
- Un fournisseur vidéo ne peut être « approved » que si l'intégration officielle, l'intégration tierce et l'usage commercial sont confirmés.
  Une source vidéo ne peut être activée que si ses droits sont « verified » et son fournisseur « approved ».
  Vidmoly, YourUpload, Sibnet, Streamwish, Uqload et Sendvid sont « blocked » au départ.
- Redis (Upstash) écrit sur disque, mais le plan gratuit n'a pas de copie de secours garantie et est limité à 500 000 commandes par mois.
  La protection, c'est la sauvegarde : **Administration > Sauvegarde et restauration** (catalogue seul, ou complète avec les comptes).
  La sauvegarde complète contient les mots de passe hachés : ne la partage pas.
- Avant toute restauration, un instantané de sécurité est enregistré (« Revenir à l'instantané précédent »).
- Au premier démarrage avec le catalogue, une copie unique des comptes est gardée (`wesh_db_pre_v1` ou `db.pre-v1.json`).

## Mot de passe oublié

- **Membre** : l'administrateur (Profil > Administration > « Mot de passe oublié d'un membre ») lui donne un mot de passe temporaire, affiché une seule fois.
  Le membre se connecte avec, puis le change dans son profil (« Changer mon mot de passe »). Ses anciennes sessions sont fermées.
- **Propriétaire / administrateur** : définis la variable `WESH_RECOVERY_CODE` dans Render (phrase secrète de 16 caractères ou plus),
  puis utilise la page « Mot de passe oublié ? » (formulaire propriétaire). Retire la variable ensuite : tant qu'elle existe, quelqu'un qui la connaît peut reprendre ton compte.
  Limites : 5 essais par heure et par IP. Un administrateur ne peut pas être réinitialisé par un autre administrateur.

## Étape 2 : catalogue indépendant (séries, saisons, films, OAV, recherche FR/EN/JA)

- Une fiche est enregistrée dans notre catalogue **seulement quand un utilisateur ouvre l'animé** (jamais de collecte en masse, maximum 5000 fiches).
- Chaque fiche a un type (série TV, film, OAV, ONA, spécial, clip) et est rattachée à une série avec ses saisons, films et suites.
- Les données AniList (« auto ») sont mises à jour, les corrections manuelles (« manual ») ne sont jamais effacées.
- Le nombre d'épisodes d'AniList est un nombre **annoncé** : il ne crée aucun épisode vérifié.
- La recherche cherche d'abord dans notre catalogue (titres français, synonymes, sans accents), puis chez AniList.
- Les comptes administrateurs (pseudos de `WESH_ADMINS`) ont automatiquement les droits Premium.
- Nouveau fichier à déposer sur GitHub : `catalog-sync.js`.

## Étape 3 : épisodes vérifiés et indicateur « aucune source »

- Un épisode n'est « vérifié » que si l'administrateur l'a déclaré (`POST /api/admin/episodes`) avec une justification obligatoire. Le nombre annoncé par AniList ne crée aucun épisode vérifié.
- La fiche sépare « Épisodes vérifiés » et « Annoncés, non vérifiés » ; chaque épisode vérifié indique « Source disponible » ou « Aucune source vidéo ».
- Une source n'est visible du public que si elle est activée, que ses droits sont « verified » et que son fournisseur est « approved ». Un fournisseur repassé en « blocked » fait disparaître ses sources.
- Supprimer un épisode vérifié supprime aussi ses sources. L'éditeur visuel pour l'administrateur arrive à l'étape 4.
- Nouveau groupe « Dérivés et histoires parallèles » dans « Saisons, films et suites ».

## Étape 4 : éditeur administrateur de la fiche

- Sur chaque fiche, l'administrateur voit « Modifier la fiche (administrateur) » : corrections des titres (FR, EN, romaji, JA), résumé français, image, année, numéro de saison.
- Un champ rempli remplace la valeur AniList ; un champ vide retire la correction. Les mises à jour AniList ne touchent jamais aux corrections.
- Rattacher une fiche à la série d'un autre animé, ou la séparer dans une nouvelle série (les séries vides sont supprimées).
- Déclarer ou supprimer des épisodes vérifiés (justification obligatoire, suppression en deux appuis).
- API (administrateur seulement, limitée à 60 actions / 10 min) : `GET/POST /api/admin/entry`, `POST /api/admin/series`, `POST /api/admin/episodes`, `POST /api/admin/episodes/delete`.
- Les adresses d'images doivent commencer par `https://`.
