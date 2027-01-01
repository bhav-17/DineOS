#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "\${BASH_SOURCE[0]}")/../.."
unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGSERVICE PGPASSFILE PGOPTIONS
export PGCONNECT_TIMEOUT=5
DB_PORT="\${SUPABASE_DB_PORT:-54322}"
if [[ ! "$DB_PORT" =~ ^[0-9]+$ ]] || (( DB_PORT < 1 || DB_PORT > 65535 )); then
  echo "Invalid SUPABASE_DB_PORT: $DB_PORT" >&2
  exit 1
fi
PGPASSWORD=postgres PGOPTIONS='-c rls.test.local_only=yes' \
  psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$DB_PORT" -U postgres -d postgres \
    -f tests/rls/tenant-isolation.sql
bash tests/rls/concurrent-order-void.sh
