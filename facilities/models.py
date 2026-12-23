from django.contrib.gis.db import models


class AdminArea(models.Model):
    """Limite administrative : région (1), département (2) ou arrondissement (3)."""

    LEVEL_REGION = 1
    LEVEL_DEPARTMENT = 2
    LEVEL_ARRONDISSEMENT = 3
    LEVEL_CHOICES = [(LEVEL_REGION, "Région"), (LEVEL_DEPARTMENT, "Département"), (LEVEL_ARRONDISSEMENT, "Arrondissement")]
    SIMPLIFY_TOLERANCE = {1: 0.01, 2: 0.003, 3: 0.001}  # en degrés

    name = models.CharField("nom", max_length=150)
    code = models.CharField("code", max_length=50, blank=True)
    level = models.PositiveSmallIntegerField("niveau", choices=LEVEL_CHOICES)
    parent = models.ForeignKey(
        "self", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="children", verbose_name="zone parente",
    )
    geom = models.MultiPolygonField("géométrie", srid=4326)
    # Version simplifiée, envoyée au navigateur (beaucoup plus légère)
    geom_simple = models.MultiPolygonField("géométrie simplifiée", srid=4326, null=True, blank=True)

    class Meta:
        verbose_name = "limite administrative"
        verbose_name_plural = "limites administratives"
        ordering = ["level", "name"]

    def __str__(self):
        return f"{self.name} ({self.get_level_display()})"

    def save(self, *args, **kwargs):
        # Calcule la géométrie simplifiée si elle manque (ex. : limite créée dans l'admin)
        if self.geom is not None and self.geom_simple is None:
            from django.contrib.gis.geos import MultiPolygon, Polygon

            simple = self.geom.simplify(self.SIMPLIFY_TOLERANCE.get(self.level, 0.003), preserve_topology=True)
            if isinstance(simple, Polygon):
                simple = MultiPolygon(simple)
            simple.srid = 4326
            self.geom_simple = simple
        super().save(*args, **kwargs)


class HealthFacility(models.Model):
    TYPE_CHOICES = [
        ("hospital", "Hôpital"),
        ("health_centre", "Centre de santé"),
        ("clinic", "Clinique / cabinet"),
        ("pharmacy", "Pharmacie"),
        ("laboratory", "Laboratoire"),
        ("dentist", "Dentiste"),
        ("other", "Autre"),
    ]
    SECTOR_CHOICES = [
        ("public", "Public"),
        ("private", "Privé"),
        ("faith", "Confessionnel / associatif"),
        ("unknown", "Inconnu"),
    ]

    name = models.CharField("nom", max_length=255, blank=True)
    facility_type = models.CharField("type", max_length=20, choices=TYPE_CHOICES, default="other", db_index=True)
    sector = models.CharField("secteur", max_length=20, choices=SECTOR_CHOICES, default="unknown", db_index=True)
    operator = models.CharField("gestionnaire", max_length=255, blank=True)
    emergency = models.BooleanField("service d'urgences", null=True, blank=True)
    beds = models.PositiveIntegerField("nombre de lits", null=True, blank=True)
    speciality = models.CharField("spécialités", max_length=255, blank=True)
    phone = models.CharField("téléphone", max_length=100, blank=True)
    email = models.EmailField("e-mail", blank=True)
    website = models.URLField("site web", blank=True)
    address = models.CharField("adresse", max_length=255, blank=True)

    region = models.ForeignKey(
        AdminArea, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="facilities_in_region", limit_choices_to={"level": 1}, verbose_name="région",
    )
    department = models.ForeignKey(
        AdminArea, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="facilities_in_department", limit_choices_to={"level": 2}, verbose_name="département",
    )
    arrondissement = models.ForeignKey(
        AdminArea, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="facilities_in_arrondissement", limit_choices_to={"level": 3}, verbose_name="arrondissement",
    )

    source = models.CharField("source", max_length=50, default="OpenStreetMap")
    osm_id = models.CharField("identifiant OSM", max_length=50, unique=True, null=True, blank=True)
    geom = models.PointField("position", srid=4326)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "structure de santé"
        verbose_name_plural = "structures de santé"
        ordering = ["name"]

    def __str__(self):
        return self.name or f"Structure sans nom #{self.pk}"

    def save(self, *args, **kwargs):
        # Rattache automatiquement la structure à sa région et son département
        if self.geom is not None:
            self.region = AdminArea.objects.filter(level=1, geom__contains=self.geom).first()
            self.department = AdminArea.objects.filter(level=2, geom__contains=self.geom).first()
            self.arrondissement = AdminArea.objects.filter(level=3, geom__contains=self.geom).first()
        super().save(*args, **kwargs)


class Report(models.Model):
    """Signalement envoyé par un utilisateur depuis la carte (erreur ou structure manquante)."""

    KIND_CHOICES = [
        ("wrong_info", "Informations incorrectes"),
        ("wrong_location", "Mauvais emplacement"),
        ("closed", "Structure fermée / n'existe plus"),
        ("duplicate", "Doublon"),
        ("missing", "Structure manquante"),
        ("other", "Autre"),
    ]
    STATUS_CHOICES = [
        ("new", "Nouveau"),
        ("done", "Traité"),
        ("rejected", "Rejeté"),
    ]

    kind = models.CharField("type de signalement", max_length=20, choices=KIND_CHOICES)
    facility = models.ForeignKey(
        HealthFacility, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="reports", verbose_name="structure concernée",
    )
    # Pour une structure manquante
    name = models.CharField("nom proposé", max_length=255, blank=True)
    facility_type = models.CharField("type proposé", max_length=20, choices=HealthFacility.TYPE_CHOICES, blank=True)
    geom = models.PointField("position proposée", srid=4326, null=True, blank=True)

    message = models.TextField("message", blank=True)
    contact = models.CharField("contact (facultatif)", max_length=150, blank=True)
    status = models.CharField("statut", max_length=10, choices=STATUS_CHOICES, default="new", db_index=True)
    admin_note = models.TextField("note de l'administrateur", blank=True)
    created_at = models.DateTimeField("reçu le", auto_now_add=True)

    class Meta:
        verbose_name = "signalement"
        verbose_name_plural = "signalements"
        ordering = ["-created_at"]

    def __str__(self):
        target = self.facility or self.name or "?"
        return f"{self.get_kind_display()} — {target}"
