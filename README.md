# HealthMap Cameroun

Carte web des structures de santé du Cameroun, inspirée de GigaMaps (UNICEF / ITU).
Stack : **Django 6.1 + GeoDjango + PostGIS + Django REST Framework (GIS) + Leaflet**.

**Mise en ligne** : voir [DEPLOY.md](DEPLOY.md) (GitHub + Neon + Render, gratuit).

## Fonctions

- Carte sombre plein écran avec les structures colorées par **secteur** (public, privé, confessionnel/associatif, inconnu).
- **Onglets par type** : hôpitaux, centres de santé, cliniques, pharmacies, autres.
- **Légende à cases à cocher** avec le nombre de structures par secteur.
- **Navigation Cameroun → Région → Département** : clic sur une zone de la carte ou de la liste, fil d'Ariane pour remonter.
  Les zones sont colorées selon leur nombre de structures.
- **Panneau de statistiques** : total, hôpitaux, structures avec urgences, répartition par type.
- **Fiche détaillée** d'une structure : gestionnaire, contacts, spécialités, lits, lien vers OSM.
- **Recherche** par nom ou gestionnaire, insensible aux accents (« hopital » trouve « Hôpital ») grâce à l'extension PostgreSQL `unaccent`,
  activée automatiquement à chaque `migrate`.
- **Regroupement** des structures proches en bulles (avec la part de chaque type en couleur), qui se séparent en zoomant.
- **Signalements** : les utilisateurs signalent une erreur sur une structure ou une structure manquante (placée sur la carte).
  Les signalements arrivent dans l'admin (*Signalements*), avec des actions « Marquer comme traité », « Rejeter »
  et « Créer la structure » pour les structures manquantes. Limite anti-abus : 10 signalements par heure et par adresse IP.
- **Ma position** : géolocalisation (ou clic sur la carte si elle est refusée), liste des structures **autour de moi** triées par distance,
  et **itinéraire** en voiture ou à pied (service OSRM gratuit des serveurs OpenStreetMap), avec lien vers Google Maps.
- **Admin Django** avec carte, pour ajouter ou corriger des structures. La région et le département
  sont rattachés automatiquement à l'enregistrement (jointure spatiale PostGIS).

## Structure du projet

```
SanteMap/
├── santemap/            paramètres, URLs
├── facilities/          l'application
│   ├── models.py        AdminArea (régions/départements), HealthFacility
│   ├── osm.py           traduction des étiquettes OSM → type, secteur…
│   ├── api_views.py     API REST (GeoJSON)
│   └── management/commands/
│       ├── import_boundaries.py
│       └── import_osm_facilities.py
├── templates/map.html
├── static/css/app.css, static/js/app.js
└── data/exemple_yaounde6_sante.geojson   (tes 13 structures de Yaoundé VI, pour tester)
```

## Installation (Windows + OSGeo4W, comme Landloom)

```bat
:: 1. Base de données (dans psql ou pgAdmin)
CREATE DATABASE santemap;
\c santemap
CREATE EXTENSION postgis;

:: 2. Environnement Python
cd SanteMap
python -m venv venv
venv\Scripts\activate
pip install -r requirements.txt

:: 3. Configuration : copie .env.example en .env et mets ton mot de passe PostgreSQL
copy .env.example .env

:: 4. Tables
python manage.py makemigrations facilities
python manage.py migrate
python manage.py createsuperuser

:: 5. Test rapide avec les données d'exemple
python manage.py import_osm_facilities data\exemple_yaounde6_sante.geojson
python manage.py runserver
```

Ouvre http://127.0.0.1:8000/ pour la carte et http://127.0.0.1:8000/admin/ pour l'administration.

## Données pour tout le Cameroun

### 1. Limites administratives (régions, départements, arrondissements)

Source recommandée : **HDX / OCHA « Cameroon - Subnational Administrative Boundaries »**
(https://data.humdata.org/dataset/cod-ab-cmr), fichier `cmr_admbnda_inc_20180104_SHP.zip`.
Il contient les 3 niveaux issus de la même source, qui s'emboîtent donc parfaitement :
10 régions (adm1), 58 départements (adm2), 360 arrondissements (adm3).
Dézippe-le dans `data\`, puis :

```bat
python manage.py import_boundaries data\cmr_admbnda_adm1_inc_20180104.shp --level 1 --name-field ADM1_FR --code-field ADM1_PCODE --replace
python manage.py import_boundaries data\cmr_admbnda_adm2_inc_20180104.shp --level 2 --name-field ADM2_FR --code-field ADM2_PCODE --replace
python manage.py import_boundaries data\cmr_admbnda_adm3_inc_20180104.shp --level 3 --name-field ADM3_FR --code-field ADM3_PCODE --replace
```

Chaque zone est rattachée automatiquement à sa zone parente, et chaque structure de santé à sa région,
son département et son arrondissement. Si un nom de champ est faux, la commande affiche la liste des champs disponibles.
Avec geoBoundaries (ADM1/ADM2/ADM3), les valeurs par défaut (`shapeName`, `shapeID`) conviennent : ne mets pas `--name-field`.
Évite de mélanger deux sources différentes entre niveaux : leurs contours ne coïncident pas exactement.

### 2. Structures de santé (OpenStreetMap)

Sur **https://overpass-turbo.eu**, colle cette requête, clique sur *Exécuter*,
puis *Exporter → GeoJSON* et enregistre le fichier dans `data/cameroun_sante_osm.geojson` :

```
[out:json][timeout:300];
area["ISO3166-1"="CM"][admin_level=2]->.cm;
(
  nwr["amenity"~"^(hospital|clinic|doctors|pharmacy|dentist)$"](area.cm);
  nwr["healthcare"](area.cm);
);
out center tags;
```

```bat
python manage.py import_osm_facilities data\cameroun_sante_osm.geojson
```

Relancer la commande plus tard met à jour les structures existantes sans doublons.
Par défaut, les structures **sans nom** sont ignorées (`--keep-unnamed` pour les garder).
QuickOSM dans QGIS ou le HOT Export Tool fonctionnent aussi, à condition d'exporter en GeoJSON.

## API

| URL | Contenu |
|---|---|
| `/api/facilities/` | Structures (GeoJSON). Filtres : `region`, `department`, `type`, `sector`, `q` |
| `/api/facilities/nearby/?lat=&lng=&radius=5` | Structures les plus proches d'un point, triées par distance (`distance_m`), rayon en km (max 50) |
| `/api/facilities/<id>/` | Une structure |
| `/api/areas/?level=1` | Régions avec `facility_count` (géométrie simplifiée) |
| `/api/areas/?level=2&parent=<id>` | Départements d'une région |
| `/api/reports/` (POST) | Envoi d'un signalement depuis la carte |
| `/api/stats/` | Totaux par type et par secteur (mêmes filtres que `/api/facilities/`) |

Exemple : `/api/facilities/?region=3&type=hospital,health_centre&sector=public`

## Comment le type et le secteur sont déduits d'OSM

Voir `facilities/osm.py`.
- **Type** : d'après `amenity` / `healthcare`, puis d'après le nom (« CSI », « CMA », « Centre de santé » →
  centre de santé ; « Clinique », « Cabinet » → clinique ; « Laboratoire » → laboratoire).
- **Secteur** : d'après `operator:type` (public, privé, religieux/ONG) ou la présence de `religion`.
  Dans OSM au Cameroun, ce champ est souvent vide : beaucoup de structures seront « Inconnu »,
  comme les écoles « Unknown » sur GigaMaps. Tu peux les corriger dans l'admin.
