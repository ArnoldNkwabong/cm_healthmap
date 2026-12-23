from django.contrib.gis.db.models.functions import Distance
from django.contrib.gis.geos import Point
from django.contrib.gis.measure import D
from django.db.models import Count, Q
from rest_framework import generics
from rest_framework.exceptions import ValidationError
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import AdminArea, HealthFacility
from .serializers import (
    AdminAreaSerializer, HealthFacilitySerializer, NearbyFacilitySerializer, ReportCreateSerializer,
)


# Les contours des zones (geom, geom_simple) sont très lourds : on ne les charge jamais
# quand on n'a besoin que du nom de la région, du département ou de l'arrondissement.
AREA_GEOMS = ("geom", "geom_simple")
FACILITY_RELATIONS = ("region", "department", "arrondissement")


def light_facilities():
    """Structures avec le nom de leurs zones, sans charger les contours des zones (économie de mémoire)."""
    return HealthFacility.objects.select_related(*FACILITY_RELATIONS).defer(
        *[f"{rel}__{g}" for rel in FACILITY_RELATIONS for g in AREA_GEOMS]
    )


def filter_facilities(qs, params):
    """Filtres communs : ?region= &department= &arrondissement= &type= &sector= &q="""
    if params.get("region"):
        qs = qs.filter(region_id=params["region"])
    if params.get("department"):
        qs = qs.filter(department_id=params["department"])
    if params.get("arrondissement"):
        qs = qs.filter(arrondissement_id=params["arrondissement"])
    if params.get("type"):
        qs = qs.filter(facility_type__in=params["type"].split(","))
    if params.get("sector"):
        qs = qs.filter(sector__in=params["sector"].split(","))
    if params.get("q"):
        # insensible aux accents et à la casse : « hopital » trouve « Hôpital » (extension unaccent)
        q = params["q"].strip()
        qs = qs.filter(Q(name__unaccent__icontains=q) | Q(operator__unaccent__icontains=q))
    return qs


class FacilityListView(generics.ListAPIView):
    """Structures de santé en GeoJSON. Ex. : /api/facilities/?region=3&type=hospital"""
    serializer_class = HealthFacilitySerializer

    def get_queryset(self):
        qs = light_facilities()
        return filter_facilities(qs, self.request.query_params)


class FacilityDetailView(generics.RetrieveAPIView):
    serializer_class = HealthFacilitySerializer
    queryset = light_facilities()


class AdminAreaListView(generics.ListAPIView):
    """
    Limites en GeoJSON avec le nombre de structures.
    ?level=1|2|3        niveau (région, département, arrondissement)
    ?ancestor=<id>      seulement les zones contenues dans cette zone (ex. : arrondissements d'une région)
    ?parent=<id>        seulement les enfants directs
    ?id=<id>            une zone précise (le niveau est alors ignoré)
    """
    serializer_class = AdminAreaSerializer

    def get_queryset(self):
        params = self.request.query_params
        # Seul le contour simplifié est envoyé : on ne charge ni le contour complet de la zone,
        # ni ceux de ses zones parentes (dont on n'utilise que le nom)
        qs = AdminArea.objects.select_related("parent__parent").defer(
            "geom", "parent__geom", "parent__geom_simple", "parent__parent__geom", "parent__parent__geom_simple",
        )
        if params.get("id"):
            area = qs.filter(id=params["id"]).first()
            level = area.level if area else 1
            qs = qs.filter(id=params["id"])
        else:
            level = int(params.get("level", 1))
            if level not in (1, 2, 3):
                raise ValidationError("level doit valoir 1, 2 ou 3.")
            qs = qs.filter(level=level)
        if params.get("parent"):
            qs = qs.filter(parent_id=params["parent"])
        if params.get("ancestor"):
            a = params["ancestor"]
            qs = qs.filter(Q(parent_id=a) | Q(parent__parent_id=a))
        related = {1: "facilities_in_region", 2: "facilities_in_department", 3: "facilities_in_arrondissement"}[level]
        return qs.annotate(facility_count=Count(related))


class StatsView(APIView):
    """Statistiques par type et par secteur, avec les mêmes filtres que /api/facilities/."""

    def get(self, request):
        qs = filter_facilities(HealthFacility.objects.all(), request.query_params)
        types = dict(HealthFacility.TYPE_CHOICES)
        sectors = dict(HealthFacility.SECTOR_CHOICES)
        by_type = qs.values("facility_type").annotate(n=Count("id")).order_by("-n")
        by_sector = qs.values("sector").annotate(n=Count("id")).order_by("-n")
        return Response({
            "total": qs.count(),
            "named": qs.exclude(name="").count(),
            "with_emergency": qs.filter(emergency=True).count(),
            "by_type": [{"key": r["facility_type"], "label": types.get(r["facility_type"]), "count": r["n"]} for r in by_type],
            "by_sector": [{"key": r["sector"], "label": sectors.get(r["sector"]), "count": r["n"]} for r in by_sector],
        })


class NearbyFacilityView(generics.ListAPIView):
    """
    Structures les plus proches d'un point, triées par distance (PostGIS).
    Ex. : /api/facilities/nearby/?lat=3.866&lng=11.516&radius=5&limit=30
    radius en km (défaut 5, max 50) ; limit : nombre max de résultats (défaut 30, max 200).
    """
    serializer_class = NearbyFacilitySerializer

    def get_queryset(self):
        params = self.request.query_params
        try:
            lat, lng = float(params["lat"]), float(params["lng"])
            radius = min(max(float(params.get("radius", 5)), 0.1), 50)
            limit = min(max(int(params.get("limit", 30)), 1), 200)
        except (KeyError, ValueError):
            raise ValidationError("Paramètres attendus : lat, lng (et optionnellement radius en km, limit).")

        here = Point(lng, lat, srid=4326)
        qs = light_facilities()
        qs = filter_facilities(qs, params)
        return (
            qs
            # pré-filtre rapide sur l'index spatial (en degrés, avec marge), puis filtre exact en mètres
            .filter(geom__dwithin=(here, radius / 111.0 * 1.5))
            .filter(geom__distance_lte=(here, D(km=radius)))
            .annotate(distance=Distance("geom", here))
            .order_by("distance")[:limit]
        )


class ReportCreateView(generics.CreateAPIView):
    """Reçoit un signalement depuis la carte (POST /api/reports/). Limité à 10 par heure et par adresse IP."""
    serializer_class = ReportCreateSerializer
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "reports"
