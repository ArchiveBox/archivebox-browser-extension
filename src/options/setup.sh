#!/bin/bash
set -euo pipefail
# Refuse a RAM-only fallback so the collection survives a browser restart.
grep -qx 'upper=data' /run/kw-base
source /opt/archivebox/env.sh
mkdir -p "$HOME/data/tmp"
cd "$HOME/data"
export DATA_DIR="$PWD" TMP_DIR="$PWD/tmp" BASE_URL="" ALLOWED_HOSTS=unkernel.localhost CSRF_TRUSTED_ORIGINS="$1"
export SERVER_SECURITY_MODE=safe-onedomain-nojsreplay WEB_CONCURRENCY=1
export SEARCH_BACKEND_ENGINE=ripgrep SEARCH_BACKEND_SONIC_ENABLED=False CHROME_PAGE_READY_TIMEOUT_MS=30000
# On a single virtual CPU, a second Chromium often fails to start before
# the crawl deadline. Save the original page, its assets and searchable text
# by default. An explicit plugin selection still belongs to the crawl.
export PLUGINS=wget,htmltotext
version=$(cat /opt/archivebox/version)
IFS= read -r password
if [ ! -f index.sqlite3 ] || [ "$(cat .archivebox_version 2>/dev/null || true)" != "$version" ]; then
    echo 'ARCHIVEBOX_STARTUP Preparing your collection…'
    if [ ! -f .archivebox_version ]; then
        test -n "$password"
        ADMIN_USERNAME=admin ADMIN_PASSWORD="$password" archivebox init </dev/null
    else
        archivebox init </dev/null
    fi
    printf '%s\n' "$version" > .archivebox_version
fi
unset password
echo 'ARCHIVEBOX_STARTUP Starting ArchiveBox…'
echo 'ARCHIVEBOX_SERVER_START'
# On a single CPU import Django once before competing with the crawl worker.
uv run --no-project --python /venv/bin/python python -m archivebox.workers.http_server \
    --host=127.0.0.1 --port=5797 >>logs/worker_uvicorn.log 2>&1 &
IFS= read -r ready
test "$ready" = ready
archivebox run --daemon >>logs/worker_runner.log 2>&1 &
wait -n
