"""
Importe des limites administratives (shapefile, GeoJSON, GeoPackage...).

Données HDX / OCHA recommandées (les 3 niveaux viennent du même jeu, ils s'emboîtent parfaitement) :
    python manage.py import_boundaries data/cmr_admbnda_adm1_inc_20180104.shp --level 1 --name-field ADM1_FR --code-field ADM1_PCODE
    python manage.py import_boundaries data/cmr_admbnda_adm2_inc_20180104.shp --level 2 --name-field ADM2_FR --code-field ADM2_PCODE
    python manage.py import_boundaries data/cmr_admbnda_adm3_inc_20180104.shp --level 3 --name-field ADM3_FR --code-field ADM3_PCODE

Données geoBoundaries (champ du nom = shapeName, valeurs par défaut) :
    python manage.py import_boundaries data/geoBoundaries-CMR-ADM1.geojson --level 1

L'ordre d'import n'a pas d'importance : chaque zone est rattachée à sa zone parente
(arrondissement → département → région) à la fin de chaque import.
"""
from django.contrib.gis.gdal import DataSource
from django.contrib.gis.geos import MultiPolygon, Polygon
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from facilities.models import AdminArea
from facilities.osm import assign_admin_areas, link_parents

LEVEL_NAMES = {1: "régions", 2: "départements", 3: "arrondissements"}


def to_multipolygon(geos_geom):
    if isinstance(geos_geom, Polygon):
        geos_geom = MultiPolygon(geos_geom)
    geos_geom.srid = 4326
    return geos_geom


class Command(BaseCommand):
    help = "Importe des régions (niveau 1), départements (niveau 2) ou arrondissements (niveau 3)."

    def add_arguments(self, parser):
        parser.add_argument("path", help="Fichier .shp, .geojson ou .gpkg")
        parser.add_argument("--level", type=int, choices=[1, 2, 3], required=True)
        parser.add_argument("--name-field", default="shapeName")
        parser.add_argument("--code-field", default="shapeID")
        parser.add_argument("--tolerance", type=float, default=None,
                            help="Tolérance de simplification en degrés (défaut : 0.01 / 0.003 / 0.001 selon le niveau)")
        parser.add_argument("--replace", action="store_true",
                            help="Supprime d'abord les limites existantes de ce niveau")

    @transaction.atomic
    def handle(self, *args, **opts):
        level = opts["level"]
        tolerance = opts["tolerance"] or AdminArea.SIMPLIFY_TOLERANCE[level]
        layer = DataSource(opts["path"])[0]

        fields = layer.fields
        if opts["name_field"] not in fields:
            raise CommandError(
                f"Champ « {opts['name_field']} » introuvable. Champs disponibles : {', '.join(fields)}\n"
                f"Indique le bon champ avec --name-field (ex. : --name-field ADM{level}_FR)."
            )
        has_code = opts["code_field"] in fields

        if opts["replace"]:
            AdminArea.objects.filter(level=level).delete()

        count = 0
        for feat in layer:
            ogr = feat.geom
            if ogr.srs and ogr.srs.srid not in (None, 4326):
                ogr.transform(4326)
            geom = to_multipolygon(ogr.geos)
            simple = to_multipolygon(geom.simplify(tolerance, preserve_topology=True))
            AdminArea.objects.create(
                name=str(feat.get(opts["name_field"])).strip(),
                code=str(feat.get(opts["code_field"])) if has_code else "",
                level=level,
                geom=geom,
                geom_simple=simple,
            )
            count += 1

        # Rattache ce niveau à son parent, et le niveau inférieur (s'il existe déjà) à ce niveau
        link_parents(level)
        link_parents(level + 1)
        assign_admin_areas()

        self.stdout.write(self.style.SUCCESS(f"{count} {LEVEL_NAMES[level]} importé(e)s."))
        orphans = AdminArea.objects.filter(level=level, parent__isnull=True).count() if level > 1 else 0
        if orphans:
            self.stdout.write(self.style.WARNING(
                f"{orphans} {LEVEL_NAMES[level]} sans zone parente : importe aussi les {LEVEL_NAMES[level - 1]} "
                "(de préférence depuis la même source de données)."
            ))
