# DevChain

Une blockchain sur laquelle les développeurs déposent leurs projets (back-end, sites web, bibliothèques) depuis une interface web.

Aucune dépendance à installer : il faut seulement **Node.js 18 ou plus récent**.

## Démarrer

```bash
npm start            # ouvre http://localhost:3000
```

1. Créez un compte (onglet _Inscription_).
2. Allez dans **Déposer un projet**, glissez vos fichiers ou un dossier entier, puis cliquez sur **Miner et ajouter à la blockchain**.
3. Ouvrez l'**Explorateur** pour voir la chaîne de blocs, ou cliquez sur **Vérifier sur la blockchain** sur un projet.

## Gérer ses projets (Phase 1)

Depuis le tableau de bord, **Ouvrir** un projet affiche sa page détaillée :

- **arborescence** des fichiers (dossiers repliables) avec une coche verte ou rouge par fichier après vérification ;
- **aperçu** du code et des fichiers texte avec numéros de ligne (200 Ko maximum ; les fichiers binaires ne sont pas affichés) ;
- **téléchargement** d'un fichier, ou de **tout le projet en ZIP**. Le ZIP contient un fichier `DEVCHAIN-PROOF.json` (hash du bloc, racine de Merkle, SHA-256 de chaque fichier) pour tout revérifier hors ligne ;
- **contrôle d'intégrité** automatique : bloc du projet (lien, hash, preuve de travail), chaîne entière, SHA-256 de chaque fichier et racine de Merkle (valeur attendue contre valeur recalculée).

Sécurité de cette partie : seul le propriétaire accède à un projet (les autres reçoivent « introuvable »), les chemins sont confinés au dossier du projet (Path Traversal impossible, même avec un bloc piégé reçu d'un voisin), les fichiers sont toujours envoyés en pièce jointe avec `nosniff`, et **aucun fichier déposé n'est jamais exécuté**.

## Accès administrateur au réseau

Les informations techniques des nœuds ne sont pas exposées dans les vues utilisateur classiques. Par défaut, `GET /api/peers` renvoie aux utilisateurs connectés un résumé sans adresse ni port.

Pour donner à un utilisateur les détails techniques du réseau, ajoutez son nom à `DEVCHAIN_ADMINS` lors du démarrage :

```bash
DEVCHAIN_ADMINS=alice,bob npm start
```

Seuls les comptes administrateurs peuvent obtenir les URL, ports et adresses des pairs via `/api/peers`. Le contrôle est effectué côté serveur ; la navigation masquée seule ne constitue pas une autorisation.

## Thème clair / sombre

Le bouton en bas du menu (ou en haut à droite de la page de connexion) bascule entre deux versions du style verre. Le choix est mémorisé ; sans choix, le thème du système est utilisé.

## Le réseau de nœuds (le « vrai » côté blockchain)

Un seul serveur pourrait réécrire toute la chaîne en cachette. Avec plusieurs nœuds, chacun garde **sa propre copie** et surveille les autres :

```bash
npm run cluster      # lance 3 nœuds : http://localhost:3001, :3002, :3003
```

```
 dépôt d'un projet sur le nœud 1
        │ minage → nouveau bloc
        ▼
 diffusion du bloc aux voisins ──► nœud 2 : vérifie (lien, hash, preuve de travail) → ajoute
                               └─► nœud 3 : vérifie (lien, hash, preuve de travail) → ajoute
```

Règles du consensus :

- un bloc reçu n'est **jamais cru sur parole** : il doit s'emboîter sur la chaîne locale et avoir une preuve de travail valide ;
- si un nœud a du retard (il était éteint) ou une branche différente, il télécharge la chaîne d'un voisin et l'adopte **seulement si elle est valide et plus longue** (règle de la chaîne la plus longue) ;
- si la chaîne locale a été falsifiée à la main, le nœud la **répare** depuis ses voisins au redémarrage ;
- les nœuds se re-vérifient toutes les 5 secondes (`SYNC_INTERVAL`).

Le tableau de bord affiche l'état de chaque nœud (blocs, dernier hash, synchronisé ou non).

### Démo « on essaie de tricher » (3 minutes)

1. `npm run cluster`, puis ouvrir http://localhost:3001 → créer un compte et déposer un projet.
2. Ouvrir http://localhost:3002 : le tableau de bord montre **le même bloc** (les comptes utilisateurs, eux, sont propres à chaque nœud).
3. Arrêter le cluster (Ctrl+C), ouvrir `data/node2/chain.json` et changer un nom de projet.
4. `npm run verify data/node2` → **chaîne INVALIDE**.
5. Relancer `npm run cluster` : le nœud 2 affiche `chaîne locale abîmée → réparée depuis http://localhost:3001`.

> Pour lancer les nœuds à la main : `PORT=3001 PEERS=http://localhost:3002 DEVCHAIN_DATA=./data/a npm start`

## Vérifier que les blocs sont bien ajoutés

```bash
npm run verify       # vérifie toute la chaîne + les fichiers (code de sortie 1 si problème)
npm test             # 23 tests automatisés (chaîne, API, projets, réseau de 3 nœuds)
```

Pour chaque bloc, le vérificateur contrôle :

- que `previousHash` est égal au `hash` du bloc précédent (le chaînage) ;
- que le hash recalculé à partir du contenu est le même que celui enregistré (aucune modification) ;
- que la preuve de travail est valide (le hash commence par N zéros) ;
- que les fichiers du projet ont toujours le même SHA-256 et la même racine de Merkle.

## Fonctionnement d'un dépôt

```
fichiers → SHA-256 de chaque fichier → racine de Merkle
        → nouveau bloc { index, timestamp, data, previousHash = hash du dernier bloc }
        → minage (recherche d'un nonce) → validation du lien → ajout et sauvegarde
```

## Structure

| Fichier                   | Rôle                                                                                                                        |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `src/blockchain.js`       | Blocs, minage, validation de la chaîne, racine de Merkle, consensus (`receiveBlock`, `replaceChain`)                        |
| `src/server.js`           | API REST, comptes (mots de passe hachés avec scrypt, jetons signés), stockage des fichiers, réseau entre nœuds              |
| `src/projects.js`         | Accès sécurisé aux fichiers d'un projet, aperçu, vérification, ZIP                                                          |
| `src/zip.js`              | Écriture de ZIP sans dépendance                                                                                             |
| `test/projects.test.js`   | Tests : détail, aperçu, téléchargements, ZIP, droits, Path Traversal                                                        |
| `scripts/cluster.js`      | Lance plusieurs nœuds qui se connaissent (`npm run cluster`)                                                                |
| `test/network.test.js`    | Tests avec 3 vrais serveurs : propagation, rattrapage, réparation, faux bloc rejeté                                         |
| `public/index.html`       | Interface web (connexion, tableau de bord, dépôt, explorateur)                                                              |
| `scripts/verify-chain.js` | Vérificateur en ligne de commande                                                                                           |
| `test/blockchain.test.js` | Tests automatisés                                                                                                           |
| `data/`                   | Créé au premier démarrage : `chain.json`, `users.json`, `storage/`, `.secret` (par nœud dans `data/nodeN/` avec le cluster) |

## API

| Méthode | Route                              | Description                                                                    |
| ------- | ---------------------------------- | ------------------------------------------------------------------------------ |
| POST    | `/api/register`, `/api/login`      | `{username, password}` → `{token}`                                             |
| GET     | `/api/chain`                       | Toute la chaîne                                                                |
| GET     | `/api/validate`                    | Rapport de validité bloc par bloc                                              |
| GET     | `/api/stats`                       | Statistiques                                                                   |
| GET     | `/api/peers`                       | État du réseau : ce nœud et ses voisins (blocs, dernier hash, synchronisé ?)   |
| GET     | `/api/peer/info`                   | Taille et dernier hash de la chaîne de ce nœud                                 |
| POST    | `/api/peer/block`                  | Reçoit un bloc d'un voisin (vérifié avant d'être ajouté)                       |
| GET     | `/api/projects`                    | Mes projets (jeton requis)                                                     |
| POST    | `/api/projects`                    | `{name, description, version, category, files:[{name, content(base64)}]}`      |
| GET     | `/api/projects/:id`                | Détail d'un projet : fichiers, tailles, SHA-256, bloc (propriétaire seulement) |
| GET     | `/api/projects/:id/verify`         | Vérifie le bloc, les fichiers et la racine de Merkle                           |
| GET     | `/api/projects/:id/preview?path=…` | Aperçu texte d'un fichier (JSON)                                               |
| GET     | `/api/projects/:id/file?path=…`    | Télécharge un fichier                                                          |
| GET     | `/api/projects/:id/zip`            | Télécharge tout le projet en ZIP + preuve                                      |

## Variables d'environnement

`PORT` (3000), `DIFFICULTY` (3, gravée dans le bloc genesis), `DEVCHAIN_DATA` (./data), `PEERS` (adresses des voisins séparées par des virgules), `NODE_URL` (adresse de ce nœud, par défaut `http://localhost:PORT`), `SYNC_INTERVAL` (5000 ms), `DEVCHAIN_SECRET` (optionnel : sinon un secret aléatoire est créé dans `data/.secret`).

## Limites actuelles (prototype)

Les nœuds se trouvent par une liste fixe (`PEERS`), sans découverte automatique, et le consensus est volontairement simple (chaîne valide la plus longue, sans gestion fine des forks ni des attaques à 51 %). Les fichiers restent sur le nœud où ils ont été déposés : seuls leurs hachages sont répliqués dans la chaîne. Les comptes utilisateurs sont propres à chaque nœud. Les projets déposés ne sont pas exécutés ni hébergés.
