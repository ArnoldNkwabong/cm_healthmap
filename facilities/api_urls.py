from django.urls import path

from . import api_views

urlpatterns = [
    path("facilities/", api_views.FacilityListView.as_view(), name="api-facilities"),
    path("facilities/nearby/", api_views.NearbyFacilityView.as_view(), name="api-facilities-nearby"),
    path("facilities/<int:pk>/", api_views.FacilityDetailView.as_view(), name="api-facility-detail"),
    path("areas/", api_views.AdminAreaListView.as_view(), name="api-areas"),
    path("stats/", api_views.StatsView.as_view(), name="api-stats"),
    path("reports/", api_views.ReportCreateView.as_view(), name="api-reports"),
]
