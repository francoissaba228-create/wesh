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
| Salons créés par semaine | 2 | illimité |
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
