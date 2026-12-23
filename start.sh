#!/bin/sh
# Démarrage en production : applique les migrations puis lance Gunicorn.
set -e

python manage.py migrate --noinput

exec gunicorn santemap.wsgi:application \
    --bind "0.0.0.0:${PORT:-8000}" \
    --workers "${WEB_CONCURRENCY:-2}" \
    --timeout 120 \
    --access-logfile -
