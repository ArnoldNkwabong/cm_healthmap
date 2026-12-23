"""Traduction des étiquettes OpenStreetMap en champs HealthMap."""
import re

from .models import AdminArea, HealthFacility

# Mots qui signalent un centre de santé public camerounais (CSI, CMA, CS...)
HEALTH_CENTRE_RE = re.compile(
    r"\b(csi|cma|cs|centre de sant[ée]|centre m[ée]dical|health cent(er|re)|dispensaire)\b", re.I
)
CLINIC_RE = re.compile(r"\b(clinique|clinic|cabinet|polyclinique)\b", re.I)
HOSPITAL_RE = re.compile(r"\b(h[ôo]pital|hospital|centre hospitalier|chu)\b", re.I)
LAB_RE = re.compile(r"\b(labo|laboratoire|laboratory)\b", re.I)


def facility_type(tags):
    amenity = (tags.get("amenity") or "").lower()
    healthcare = (tags.get("healthcare") or "").lower()
    name = tags.get("name") or ""

    if amenity == "pharmacy" or healthcare == "pharmacy":
        return "pharmacy"
    if amenity == "dentist" or healthcare == "dentist":
        return "dentist"
    if healthcare == "laboratory" or LAB_RE.search(name):
        return "laboratory"
    if healthcare == "centre" or HEALTH_CENTRE_RE.search(name):
        return "health_centre"
    if CLINIC_RE.search(name) or amenity in ("clinic", "doctors") or healthcare in ("clinic", "doctor"):
        return "clinic"
    if amenity == "hospital" or healthcare == "hospital" or HOSPITAL_RE.search(name):
        return "hospital"
    return "other"


def sector(tags):
    op_type = (tags.get("operator:type") or "").lower()
    if op_type in ("public", "government", "governmental", "military"):
        return "public"
    if op_type in ("private", "private_for_profit"):
        return "private"
    if op_type in ("religious", "ngo", "community", "charity", "private_non_profit") or tags.get("religion"):
        return "faith"
    return "unknown"


def _int(value):
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


def _bool(value):
    if value is None:
        return None
    return str(value).lower() in ("yes", "true", "1")


def fields_from_tags(tags):
    """Renvoie un dict de champs HealthFacility à partir des étiquettes OSM."""
    address = ", ".join(
        p for p in (
            " ".join(x for x in (tags.get("addr:housenumber"), tags.get("addr:street")) if x),
            tags.get("addr:suburb"),
            tags.get("addr:city"),
        ) if p
    )
    website = tags.get("website") or tags.get("contact:website") or ""
    if website and not website.startswith(("http://", "https://")):
        website = "https://" + website
    return {
        "name": (tags.get("name") or tags.get("name:fr") or tags.get("name:en") or "")[:255],
        "facility_type": facility_type(tags),
        "sector": sector(tags),
        "operator": (tags.get("operator") or "")[:255],
        "emergency": _bool(tags.get("emergency")),
        "beds": _int(tags.get("beds")),
        "speciality": (tags.get("healthcare:speciality") or "").replace(";", ", ")[:255],
        "phone": (tags.get("phone") or tags.get("contact:phone") or "")[:100],
        "email": (tags.get("email") or tags.get("contact:email") or "")[:254],
        "website": website[:200],
        "address": address[:255],
    }


def assign_admin_areas():
    """Rattache toutes les structures à leur région et département (jointure spatiale)."""
    HealthFacility.objects.update(region=None, department=None, arrondissement=None)
    for level, field in ((1, "region"), (2, "department"), (3, "arrondissement")):
        for area in AdminArea.objects.filter(level=level):
            HealthFacility.objects.filter(geom__within=area.geom).update(**{field: area})


def link_parents(level):
    """Rattache chaque zone du niveau donné à la zone parente qui la contient (niveau - 1)."""
    if level <= 1:
        return
    for area in AdminArea.objects.filter(level=level):
        area.parent = AdminArea.objects.filter(level=level - 1, geom__contains=area.geom.point_on_surface).first()
        area.save(update_fields=["parent"])
