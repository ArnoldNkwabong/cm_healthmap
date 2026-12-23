# Mettre HealthMap en ligne

Architecture gratuite retenue :

| Rôle | Service | Pourquoi |
|---|---|---|
| Code | **GitHub** | Dépôt du projet, base du déploiement et du portfolio |
| Base de données | **Neon** | PostgreSQL + PostGIS, offre gratuite permanente (100 projets → une base par app) |
| Application | **Render** | Construit l'image Docker à chaque `git push`, HTTPS gratuit (`https://<nom>.onrender.com`) |

> Limite de l'offre gratuite Render : le service se met en veille après 15 minutes sans visite ;
> la visite suivante attend environ une minute le temps du réveil.

---

## Étape 1 — Mettre le code sur GitHub

1. Sur https://github.com, clique sur **New repository**.
   - Nom conseillé : `healthmap-cameroun` (garde la même logique pour tes futures apps : `schoolmap-…`, `mapillary-…`).
   - Visibilité : **Public** pour le portfolio (aucun secret n'est dans le code : ils sont dans `.env`, exclu par `.gitignore`).
   - Ne coche **pas** « Add a README » (le projet en a déjà un).
2. Dans le terminal de VS Code, à la racine de `SanteMap` :

```bat
git init
git add .
git status
```

   **Vérifie dans la liste que `.env` n'apparaît PAS.** S'il apparaît, arrête-toi et préviens-moi.

```bat
git commit -m "HealthMap : première version"
git branch -M main
git remote add origin https://github.com/<ton-compte>/healthmap-cameroun.git
git push -u origin main
```

(Si tu préfères une interface graphique, **GitHub Desktop** fait la même chose : *Add local repository* → *Publish repository*.)

---

## Étape 2 — Créer la base de données sur Neon

1. Crée un compte sur https://neon.com (avec ton compte GitHub, c'est le plus simple).
2. **New project** :
   - Nom : `healthmap`
   - Région : **AWS Europe Central (Frankfurt)** — la même que le service Render, pour des requêtes rapides.
3. Dans le tableau de bord du projet, clique sur **Connect** et copie la **connection string**. Elle ressemble à :
   `postgresql://neondb_owner:xxxxxxxx@ep-xxxx-xxxx.eu-central-1.aws.neon.tech/neondb?sslmode=require`
   Garde-la pour toi : elle contient le mot de passe.

PostGIS et `unaccent` sont activés automatiquement par `migrate` (étape 3).

---

## Étape 3 — Remplir la base en ligne depuis ton PC

Le plus simple : relancer les commandes d'import que tu connais, mais vers Neon.

1. Dans ton fichier `.env`, ajoute la ligne (avec ta vraie adresse) :

```
DATABASE_URL=postgresql://neondb_owner:xxxxxxxx@ep-xxxx.eu-central-1.aws.neon.tech/neondb?sslmode=require
```

   Tant que cette ligne est présente, **toutes les commandes `manage.py` travaillent sur la base Neon** et non plus sur ta base locale.

2. Lance :

```bat
python manage.py migrate
python manage.py import_boundaries data\boundaries\cm_regions.geojson --level 1 --name-field name --replace
python manage.py import_boundaries data\boundaries\cm_departements.geojson --level 2 --name-field name --replace
python manage.py import_boundaries data\boundaries\cm_arrondissements.geojson --level 3 --name-field name --replace
python manage.py import_osm_facilities data\cameroun_sante_osm.geojson
python manage.py createsuperuser
```

   Choisis un **mot de passe administrateur solide** : l'admin sera accessible sur internet.

3. Remets la ligne en commentaire dans `.env` pour retravailler en local :

```
# DATABASE_URL=postgresql://...
```

> Les corrections faites dans ton admin local (régions renommées, signalements…) ne sont pas copiées :
> refais-les dans l'admin en ligne après la mise en ligne.

---

## Étape 4 — Déployer sur Render

1. Crée un compte sur https://render.com avec ton compte GitHub.
2. **New +** → **Blueprint** → choisis le dépôt `healthmap-cameroun`.
   Render lit le fichier `render.yaml` et prépare le service `healthmap-cameroun` (Docker, offre gratuite, Francfort).
3. Render demande la valeur de **`DATABASE_URL`** : colle l'adresse Neon de l'étape 2.
   `DJANGO_SECRET_KEY` est générée automatiquement, `DJANGO_DEBUG` vaut `False`.
4. Clique sur **Apply**. La première construction prend quelques minutes (installation de GDAL).
   Tu peux suivre les journaux dans l'onglet **Logs**.
5. L'app est en ligne sur `https://healthmap-cameroun.onrender.com` (le nom exact est affiché par Render).

---

## Après la mise en ligne

- **Mettre à jour l'app** : modifie le code, puis `git add .`, `git commit -m "…"`, `git push`.
  Render reconstruit et redéploie automatiquement.
- **Administration** : `https://<ton-app>.onrender.com/admin/` (signalements, corrections, ajouts).
- **Géolocalisation sur téléphone** : fonctionne, car le site est en HTTPS.
- **Nom de domaine** plus tard : Render permet d'en ajouter un (onglet *Settings → Custom Domains*) ;
  ajoute-le aussi dans la variable `DJANGO_ALLOWED_HOSTS`.
- **Passer sur un VPS** plus tard : le `Dockerfile` fonctionne tel quel sur n'importe quel serveur avec Docker.

## En cas de problème

| Symptôme dans les logs Render | Cause probable |
|---|---|
| `DJANGO_SECRET_KEY doit être défini` | La variable a été supprimée : recrée-la dans *Environment* |
| `could not translate host name` / `password authentication failed` | `DATABASE_URL` mal copiée |
| `DisallowedHost` | Domaine personnalisé non ajouté à `DJANGO_ALLOWED_HOSTS` |
| La page met ~1 min à s'afficher | Réveil normal après la mise en veille de l'offre gratuite |
