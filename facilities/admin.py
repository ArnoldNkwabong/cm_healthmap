from django.contrib import messages
from django.contrib.gis import admin

from .models import AdminArea, HealthFacility, Report


@admin.register(HealthFacility)
class HealthFacilityAdmin(admin.GISModelAdmin):
    list_display = ("name", "facility_type", "sector", "region", "department", "arrondissement", "source", "updated_at")
    list_filter = ("facility_type", "sector", "region", "emergency", "source")
    search_fields = ("name", "operator", "osm_id")
    readonly_fields = ("region", "department", "arrondissement", "created_at", "updated_at")
    gis_widget_kwargs = {"attrs": {"default_lat": 7.37, "default_lon": 12.35, "default_zoom": 6}}
    fieldsets = (
        ("Identification", {"fields": ("name", "facility_type", "sector", "operator")}),
        ("Services", {"fields": ("emergency", "beds", "speciality")}),
        ("Contact", {"fields": ("phone", "email", "website", "address")}),
        ("Localisation", {"fields": ("geom", "region", "department", "arrondissement")}),
        ("Source", {"fields": ("source", "osm_id", "created_at", "updated_at")}),
    )


@admin.register(AdminArea)
class AdminAreaAdmin(admin.GISModelAdmin):
    list_display = ("name", "level", "parent", "code")
    list_filter = ("level",)
    search_fields = ("name", "code")
    exclude = ("geom_simple",)


@admin.register(Report)
class ReportAdmin(admin.GISModelAdmin):
    list_display = ("created_at", "kind", "facility", "name", "status", "short_message")
    list_filter = ("status", "kind", "created_at")
    search_fields = ("name", "message", "facility__name", "contact")
    list_editable = ("status",)
    readonly_fields = ("created_at",)
    autocomplete_fields = ("facility",)
    gis_widget_kwargs = {"attrs": {"default_lat": 7.37, "default_lon": 12.35, "default_zoom": 6}}
    actions = ["mark_done", "mark_rejected", "create_facility"]
    fieldsets = (
        ("Signalement", {"fields": ("kind", "facility", "message", "contact", "created_at")}),
        ("Structure manquante", {"fields": ("name", "facility_type", "geom")}),
        ("Traitement", {"fields": ("status", "admin_note")}),
    )

    @admin.display(description="message")
    def short_message(self, obj):
        return (obj.message[:80] + "…") if len(obj.message) > 80 else obj.message

    @admin.action(description="Marquer comme traité")
    def mark_done(self, request, queryset):
        self.message_user(request, f"{queryset.update(status='done')} signalement(s) marqué(s) comme traité(s).")

    @admin.action(description="Marquer comme rejeté")
    def mark_rejected(self, request, queryset):
        self.message_user(request, f"{queryset.update(status='rejected')} signalement(s) rejeté(s).")

    @admin.action(description="Créer la structure (signalements « structure manquante »)")
    def create_facility(self, request, queryset):
        created = 0
        for report in queryset.filter(kind="missing", geom__isnull=False):
            facility = HealthFacility.objects.create(
                name=report.name, facility_type=report.facility_type or "other",
                geom=report.geom, source="Signalement",
            )
            report.facility = facility
            report.status = "done"
            report.save(update_fields=["facility", "status"])
            created += 1
        level = messages.SUCCESS if created else messages.WARNING
        self.message_user(request, f"{created} structure(s) créée(s). Pensez à compléter leur fiche.", level)
