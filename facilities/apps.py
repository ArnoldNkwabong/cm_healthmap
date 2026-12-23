from django.apps import AppConfig
from django.db.models.signals import post_migrate


def create_unaccent_extension(using="default", **kwargs):
    """Active l'extension PostgreSQL « unaccent » (recherche insensible aux accents) après chaque migrate."""
    from django.db import connections

    with connections[using].cursor() as cursor:
        cursor.execute("CREATE EXTENSION IF NOT EXISTS unaccent;")


class FacilitiesConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "facilities"
    verbose_name = "Structures de santé"

    def ready(self):
        post_migrate.connect(create_unaccent_extension, sender=self)
