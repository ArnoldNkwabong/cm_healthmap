"""
Importe des structures de santé depuis un export GeoJSON d'OpenStreetMap
(overpass turbo, HOT Export Tool, QuickOSM dans QGIS...).

    python manage.py import_osm_facilities data/cameroun_sante_osm.geojson

Relancer la commande met à jour les structures déjà importées (même identifiant OSM)
sans créer de doublons. Les structures ajoutées à la main dans l'admin ne sont pas touchées.
"""
import json

from django.contrib.gis.geos import GEOSGeometry, Point
from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from facilities.models import HealthFacility
from facilities.osm import assign_admin_areas, fields_from_tags

BATCH = 500  # structures envoyées par paquet (rapide même vers une base distante comme Neon)

HEALTH_AMENITIES = {"hospital", "clinic", "doctors", "pharmacy", "dentist"}


def osm_id_of(feature):
    props = feature.get("properties") or {}
    if isinstance(feature.get("id"), str) and "/" in feature["id"]:
        return feature["id"]                      # overpass turbo : "node/123"
    if props.get("@id"):
        value = str(props["@id"])
        return value if "/" in value else f"{props.get('@type', 'node')}/{value}"
    if props.get("osm_id"):                       # HOT Export Tool / QuickOSM
        return f"{props.get('osm_type', 'node')}/{props['osm_id']}"
    return None


def tags_of(feature):
    props = dict(feature.get("properties") or {})
    if isinstance(props.get("tags"), dict):      # certains exports imbriquent les étiquettes
        props.update(props.pop("tags"))
    return props


def point_of(geometry):
    geom = GEOSGeometry(json.dumps(geometry), srid=4326)
    if not isinstance(geom, Point):
        geom = geom.point_on_surface              # bâtiment ou site → point à l'intérieur
    geom.srid = 4326
    return geom


class Command(BaseCommand):
    help = "Importe les structures de santé d'un fichier GeoJSON OpenStreetMap."

    def add_arguments(self, parser):
        parser.add_argument("path", help="Fichier GeoJSON")
        parser.add_argument("--keep-unnamed", action="store_true",
                            help="Garde aussi les structures sans nom (ignorées par défaut)")

    @transaction.atomic
    def handle(self, *args, **opts):
        with open(opts["path"], encoding="utf-8") as fh:
            data = json.load(fh)

        # Une seule requête pour connaître les structures OSM déjà en base
        existing = dict(HealthFacility.objects.filter(osm_id__isnull=False).values_list("osm_id", "id"))
        now = timezone.now()
        to_create, to_update, seen = [], [], set()
        skipped = 0

        for feature in data.get("features", []):
            tags = tags_of(feature)
            is_health = tags.get("amenity") in HEALTH_AMENITIES or tags.get("healthcare")
            if not is_health or not feature.get("geometry"):
                skipped += 1
                continue
            fields = fields_from_tags(tags)
            if not fields["name"] and not opts["keep_unnamed"]:
                skipped += 1
                continue
            osm_id = osm_id_of(feature)
            if osm_id and osm_id in seen:      # même entité présente deux fois dans le fichier
                skipped += 1
                continue
            if osm_id:
                seen.add(osm_id)

            fields["geom"] = point_of(feature["geometry"])
            fields["source"] = "OpenStreetMap"
            if osm_id in existing:
                to_update.append(HealthFacility(id=existing[osm_id], osm_id=osm_id, updated_at=now, **fields))
            else:
                to_create.append(HealthFacility(osm_id=osm_id, **fields))

        self.stdout.write(f"{len(to_create)} structures à créer, {len(to_update)} à mettre à jour…")
        # bulk_create / bulk_update n'appellent pas save() : pas de requête spatiale par structure
        HealthFacility.objects.bulk_create(to_create, batch_size=BATCH)
        update_fields = [f for f in fields_from_tags({}).keys()] + ["geom", "source", "updated_at"]
        HealthFacility.objects.bulk_update(to_update, update_fields, batch_size=200)

        self.stdout.write("Rattachement aux régions, départements et arrondissements…")
        assign_admin_areas()

        self.stdout.write(self.style.SUCCESS(
            f"{len(to_create)} structures créées, {len(to_update)} mises à jour, {skipped} entités ignorées."
        ))
