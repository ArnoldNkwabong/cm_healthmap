from django.contrib import admin
from django.urls import include, path

admin.site.site_header = "SantéMap — Administration"
admin.site.site_title = "SantéMap"
admin.site.index_title = "Gestion des structures de santé"

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/", include("facilities.api_urls")),
    path("", include("facilities.urls")),
]
