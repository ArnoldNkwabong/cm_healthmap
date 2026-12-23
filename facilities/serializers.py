from rest_framework import serializers
from rest_framework_gis.serializers import GeoFeatureModelSerializer

from .models import AdminArea, HealthFacility, Report


class HealthFacilitySerializer(GeoFeatureModelSerializer):
    type_label = serializers.CharField(source="get_facility_type_display", read_only=True)
    sector_label = serializers.CharField(source="get_sector_display", read_only=True)
    region_name = serializers.CharField(source="region.name", default=None, read_only=True)
    department_name = serializers.CharField(source="department.name", default=None, read_only=True)
    arrondissement_name = serializers.CharField(source="arrondissement.name", default=None, read_only=True)

    class Meta:
        model = HealthFacility
        geo_field = "geom"
        fields = (
            "id", "name", "facility_type", "type_label", "sector", "sector_label",
            "operator", "emergency", "beds", "speciality", "phone", "email", "website",
            "address", "region", "region_name", "department", "department_name",
            "arrondissement", "arrondissement_name",
            "source", "osm_id", "updated_at",
        )


class AdminAreaSerializer(GeoFeatureModelSerializer):
    facility_count = serializers.IntegerField(read_only=True)
    ancestors = serializers.SerializerMethodField()

    class Meta:
        model = AdminArea
        geo_field = "geom_simple"
        fields = ("id", "name", "code", "level", "parent", "ancestors", "facility_count")

    def get_ancestors(self, obj):
        """Zones parentes, de la région à la zone juste au-dessus : [{id, name, level}, …]."""
        chain, parent = [], obj.parent
        while parent is not None:
            chain.insert(0, {"id": parent.id, "name": parent.name, "level": parent.level})
            parent = parent.parent
        return chain


class NearbyFacilitySerializer(HealthFacilitySerializer):
    """Structure + distance à vol d'oiseau (en mètres) depuis la position de l'utilisateur."""
    distance_m = serializers.SerializerMethodField()

    class Meta(HealthFacilitySerializer.Meta):
        fields = HealthFacilitySerializer.Meta.fields + ("distance_m",)

    def get_distance_m(self, obj):
        return round(obj.distance.m) if getattr(obj, "distance", None) is not None else None


class ReportCreateSerializer(serializers.ModelSerializer):
    """Signalement envoyé depuis la carte. lat/lng servent pour une structure manquante."""
    lat = serializers.FloatField(required=False, write_only=True, min_value=-90, max_value=90)
    lng = serializers.FloatField(required=False, write_only=True, min_value=-180, max_value=180)
    website = serializers.CharField(required=False, allow_blank=True, write_only=True)  # piège à robots (champ caché)

    class Meta:
        model = Report
        fields = ("id", "kind", "facility", "name", "facility_type", "message", "contact", "lat", "lng", "website")
        read_only_fields = ("id",)

    def validate(self, data):
        if data.pop("website", ""):
            raise serializers.ValidationError("Signalement refusé.")
        lat, lng = data.pop("lat", None), data.pop("lng", None)
        if data["kind"] == "missing":
            if not data.get("name", "").strip():
                raise serializers.ValidationError({"name": "Indiquez le nom de la structure."})
            if lat is None or lng is None:
                raise serializers.ValidationError({"lat": "Placez la structure sur la carte."})
            from django.contrib.gis.geos import Point
            data["geom"] = Point(lng, lat, srid=4326)
            data["facility"] = None
        else:
            if not data.get("facility"):
                raise serializers.ValidationError({"facility": "Structure concernée manquante."})
            if len(data.get("message", "").strip()) < 5:
                raise serializers.ValidationError({"message": "Décrivez le problème en quelques mots."})
        return data
