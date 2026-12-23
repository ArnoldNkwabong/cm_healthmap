# Image de production de HealthMap (Django + GeoDjango).
# GeoDjango a besoin des bibliothèques GDAL, GEOS et PROJ : on les installe depuis Debian.
FROM python:3.13-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends gdal-bin \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt .
RUN pip install -r requirements.txt

COPY . .

# Fichiers statiques collectés à la construction de l'image (servis ensuite par WhiteNoise)
RUN DJANGO_DEBUG=False DJANGO_SECRET_KEY=build-only python manage.py collectstatic --noinput

# Utilisateur sans privilèges pour exécuter l'app
RUN useradd --create-home appuser && chown -R appuser /app
USER appuser

# Render (et la plupart des hébergeurs) indiquent le port à utiliser dans $PORT
ENV PORT=8000
EXPOSE 8000
CMD ["sh", "./start.sh"]
