#!/bin/sh
# Create/update the non-owner application role on first database init.
# The app services connect as csq_app; only DATABASE_URL_UNPOOLED uses the
# owner role for migrations.
set -eu
if [ -z "${CSQ_APP_PASSWORD:-}" ]; then
  echo "CSQ_APP_PASSWORD not set; skipping csq_app role init" >&2
  exit 0
fi
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v csq_pw="$CSQ_APP_PASSWORD" <<'EOSQL'
SELECT format('CREATE ROLE csq_app LOGIN PASSWORD %L', :'csq_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'csq_app') \gexec
ALTER ROLE csq_app WITH LOGIN PASSWORD :'csq_pw';
DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO csq_app', current_database());
END $$;
EOSQL
