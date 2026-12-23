"""
Paramètres Django du projet HealthMap.

Les valeurs sensibles (clé secrète, mot de passe PostgreSQL) se lisent :
- en local : dans le fichier .env à la racine du projet (copie .env.example en .env) ;
- en ligne (Render) : dans les variables d'environnement du service.
"""

import os
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

BASE_DIR = Path(__file__).resolve().parent.parent


# --- Lecture simple du fichier .env (sans dépendance externe) ---------------
def _load_env(path):
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_env(BASE_DIR / ".env")


def env(key, default=None):
    return os.environ.get(key, default)


DEBUG = env("DJANGO_DEBUG", "True") == "True"
SECRET_KEY = env("DJANGO_SECRET_KEY", "dev-uniquement-a-changer" if DEBUG else None)
if not SECRET_KEY:
    raise RuntimeError("DJANGO_SECRET_KEY doit être défini en production (DJANGO_DEBUG=False).")

ALLOWED_HOSTS = [h.strip() for h in env("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1").split(",") if h.strip()]
# Render fournit automatiquement l'adresse publique du service (ex. healthmap.onrender.com)
RENDER_HOST = env("RENDER_EXTERNAL_HOSTNAME")
if RENDER_HOST:
    ALLOWED_HOSTS.append(RENDER_HOST)
CSRF_TRUSTED_ORIGINS = [f"https://{h}" for h in ALLOWED_HOSTS if h not in ("localhost", "127.0.0.1")]


# --- GDAL / GEOS sous Windows (OSGeo4W), comme dans Landloom -----------------
if os.name == "nt":
    OSGEO4W = env("OSGEO4W_ROOT", r"C:\OSGeo4W")
    os.environ["PATH"] = os.path.join(OSGEO4W, "bin") + os.pathsep + os.environ["PATH"]
    GDAL_LIBRARY_PATH = env("GDAL_LIBRARY_PATH", os.path.join(OSGEO4W, "bin", "gdal313.dll"))
    GEOS_LIBRARY_PATH = env("GEOS_LIBRARY_PATH", os.path.join(OSGEO4W, "bin", "geos_c.dll"))
    os.environ["OSR_USE_NON_DEPRECATED"] = "NO"
    os.environ["PROJ_LIB"] = os.path.join(OSGEO4W, "share", "proj")
    os.environ["GDAL_DATA"] = os.path.join(OSGEO4W, "share", "gdal")


INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "django.contrib.gis",
    "django.contrib.postgres",   # recherche insensible aux accents (unaccent)
    "rest_framework",
    "rest_framework_gis",
    "facilities",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",   # sert les fichiers statiques en production
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "santemap.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [BASE_DIR / "templates"],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "santemap.wsgi.application"

def database_from_url(url):
    """Convertit une adresse postgresql://user:motdepasse@hote:port/base?sslmode=require (Neon, Render…)."""
    u = urlparse(url)
    return {
        "ENGINE": "django.contrib.gis.db.backends.postgis",
        "NAME": unquote(u.path.lstrip("/")),
        "USER": unquote(u.username or ""),
        "PASSWORD": unquote(u.password or ""),
        "HOST": u.hostname or "",
        "PORT": str(u.port or 5432),
        "OPTIONS": {k: v[0] for k, v in parse_qs(u.query).items()},
        "CONN_MAX_AGE": 60,
        "CONN_HEALTH_CHECKS": True,
    }


if env("DATABASE_URL"):   # en ligne : une seule variable fournie par l'hébergeur de la base
    DATABASES = {"default": database_from_url(env("DATABASE_URL"))}
else:                      # en local : les variables DB_* du fichier .env
    DATABASES = {
        "default": {
            "ENGINE": "django.contrib.gis.db.backends.postgis",
            "NAME": env("DB_NAME", "santemap"),
            "USER": env("DB_USER", "postgres"),
            "PASSWORD": env("DB_PASSWORD", ""),
            "HOST": env("DB_HOST", "localhost"),
            "PORT": env("DB_PORT", "5432"),
        }
    }

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "fr-fr"
TIME_ZONE = "Africa/Douala"
USE_I18N = True
USE_TZ = True

STATIC_URL = "static/"
STATICFILES_DIRS = [BASE_DIR / "static"]
STATIC_ROOT = BASE_DIR / "staticfiles"
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    # En production, WhiteNoise compresse les fichiers et leur ajoute une empreinte (cache longue durée)
    "staticfiles": {
        "BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage" if DEBUG
        else "whitenoise.storage.CompressedManifestStaticFilesStorage",
    },
}

# --- Sécurité en production (HTTPS fourni par l'hébergeur) -------------------
if not DEBUG:
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
    SECURE_SSL_REDIRECT = True
    SESSION_COOKIE_SECURE = True
    CSRF_COOKIE_SECURE = True
    SECURE_HSTS_SECONDS = 60 * 60 * 24 * 30   # 30 jours
    SECURE_CONTENT_TYPE_NOSNIFF = True

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"console": {"class": "logging.StreamHandler"}},
    "root": {"handlers": ["console"], "level": "WARNING"},
}

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# La carte est publique (comme GigaMaps) : l'API est en lecture seule pour tous.
# Les ajouts / modifications se font dans l'admin Django.
REST_FRAMEWORK = {
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.AllowAny"],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PAGINATION_CLASS": None,
    # Limite anti-abus pour les signalements envoyés depuis la carte (par adresse IP)
    "DEFAULT_THROTTLE_RATES": {"reports": "10/hour"},
}
