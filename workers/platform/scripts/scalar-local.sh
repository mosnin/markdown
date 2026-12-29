#!/usr/bin/env bash
# Local, synthetic database only. Requires a non-root user with PostgreSQL,
# pgvector, pgcrypto and a trusted Scalar checkout with generated Prisma.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
root=$(cd "${PRODUCT_SOURCES:-../../../sources}/scalar" && pwd)
platform=$(cd "${ADMETOS_PLATFORM:-../../../Admetos/platform}" && pwd)
for command in pg_ctl initdb psql node; do command -v "$command" >/dev/null; done
work=$(mktemp -d /tmp/poggle-scalar.XXXXXXXX)
port=55491
function close_scalar_fixture() {
  pg_ctl -D "$work/db" -m fast -w stop >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap close_scalar_fixture EXIT
# Each run has a private socket directory. Disable TCP, even on loopback.
# Never reuse a configured data source.
unset PGDATABASE PGUSER PGPASSWORD PGSERVICE PGSERVICEFILE PGHOSTADDR PGOPTIONS
initdb -U postgres -D "$work/db" --auth-local=trust --auth-host=scram-sha-256 --no-locale -E UTF8 >/dev/null
pg_ctl -D "$work/db" -l "$work/db.log" -o "-h '' -p $port -k $work" -w start >/dev/null
export PGHOST=$work PGPORT=$port PGUSER=postgres
psql -X -v ON_ERROR_STOP=1 -q -d postgres <<SQL
CREATE ROLE scalar LOGIN;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE DATABASE scalar_test OWNER scalar;
SQL
psql -X -v ON_ERROR_STOP=1 -q -d scalar_test <<SQL
CREATE EXTENSION vector;
CREATE EXTENSION pgcrypto;
ALTER SCHEMA public OWNER TO scalar;
SQL
PGUSER=scalar PGOPTIONS="-c client_min_messages=warning" psql -X -v ON_ERROR_STOP=1 -q -d scalar_test -f "$root/prisma/supabase-setup.sql" >/dev/null
env -i HOME="$HOME" PATH="$PATH" LANG=C.UTF-8 NEXT_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 \
  SCALAR_LOCAL_FIXTURE=1 POSTGRES_PRISMA_URL="postgresql://scalar@socket.invalid:$port/scalar_test?host=$work" \
  SCALAR_SOURCE="$root" TSX_TSCONFIG_PATH="$root/tsconfig.json" \
  ADMETOS_PLATFORM="$platform" node --import tsx scripts/scalar-local.mjs
