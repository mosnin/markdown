#!/usr/bin/env bash
# Throwaway PostgreSQL 16 for the database tests. Offline: no Docker, no
# Supabase CLI, no network.
#
#   scripts/db_test.sh            start a cluster, apply the Supabase
#                                 scaffolding and every migration, stop it.
#                                 Exits non-zero naming the first migration
#                                 that fails.
#   scripts/db_test.sh up DIR     the same, but leave the cluster running with
#                                 its files in DIR (which must not exist yet).
#                                 The last line on stdout is its URL.
#   scripts/db_test.sh down DIR   stop the cluster in DIR and delete DIR.
#
# Needs the PostgreSQL 16 server binaries and two extensions Supabase ships
# that stock PostgreSQL does not: pgvector and pg_cron. On Debian or Ubuntu:
#   apt-get install postgresql-16 postgresql-16-pgvector postgresql-16-cron
# POGGLE_PG_BIN overrides where the binaries are looked for.
#
# The scaffolding (roles, auth, storage, realtime) is
# supabase/tests/supabase_scaffold.sql. Each migration runs in its own
# transaction, as `supabase db push` runs it, except the few that open and
# commit their own. supabase/tests/replay_shims/<migration file name>, when
# there is one, runs just before that migration in the same transaction: a
# workaround for a migration that cannot replay on a fresh database.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIGRATIONS="$ROOT/supabase/migrations"
SCAFFOLD="$ROOT/supabase/tests/supabase_scaffold.sql"
SHIMS="$ROOT/supabase/tests/replay_shims"
DB_NAME="poggle_test"

die() { echo "db_test: $*" >&2; exit 1; }
say() { echo "db_test: $*" >&2; }

find_bin() {
  if [[ -n "${POGGLE_PG_BIN:-}" ]]; then echo "$POGGLE_PG_BIN"; return; fi
  for d in /usr/lib/postgresql/16/bin /opt/homebrew/opt/postgresql@16/bin \
           /usr/local/opt/postgresql@16/bin /usr/pgsql-16/bin; do
    [[ -x "$d/initdb" ]] && { echo "$d"; return; }
  done
  local initdb
  initdb="$(command -v initdb || true)"
  [[ -n "$initdb" ]] && { dirname "$initdb"; return; }
  die "PostgreSQL 16 server binaries not found; install postgresql-16 or set POGGLE_PG_BIN"
}

BIN="$(find_bin)"
PSQL="$BIN/psql"
[[ -x "$PSQL" ]] || PSQL="$(command -v psql || true)"
[[ -n "$PSQL" ]] || die "psql not found"

# initdb and postgres refuse to run as root. As root, run them as an
# unprivileged user (POGGLE_PG_USER, default postgres).
as_pg() {
  if [[ "$(id -u)" == "0" ]]; then
    runuser -u "${POGGLE_PG_USER:-postgres}" -- "$@"
  else
    "$@"
  fi
}

check_server() {
  local version share
  version="$("$BIN/postgres" --version | sed -E 's/[^0-9]*([0-9]+).*/\1/')"
  [[ "$version" == "16" ]] || die "expected PostgreSQL 16, found $("$BIN/postgres" --version)"
  share="$("$BIN/pg_config" --sharedir 2>/dev/null || echo /usr/share/postgresql/16)"
  [[ -f "$share/extension/vector.control" ]] \
    || die "pgvector is not installed for this server (apt-get install postgresql-16-pgvector)"
  [[ -f "$share/extension/pg_cron.control" ]] \
    || die "pg_cron is not installed for this server (apt-get install postgresql-16-cron)"
}

psql_db() {
  local port="$1"; shift
  PGOPTIONS="-c client_min_messages=warning" \
    "$PSQL" -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U postgres -d "$DB_NAME" "$@"
}

start_cluster() {
  local dir="$1" port tries=0
  mkdir -p "$dir/data"
  if [[ "$(id -u)" == "0" ]]; then
    chown -R "${POGGLE_PG_USER:-postgres}" "$dir"
    chmod 755 "$dir"
  fi
  as_pg "$BIN/initdb" -D "$dir/data" -U postgres --auth=trust -E UTF8 --no-locale >"$dir/initdb.log" 2>&1 \
    || { cat "$dir/initdb.log" >&2; die "initdb failed"; }
  while :; do
    port=$(( 20000 + RANDOM % 40000 ))
    if as_pg "$BIN/pg_ctl" -D "$dir/data" -l "$dir/server.log" -w -t 30 start -o \
        "-p $port -c listen_addresses=127.0.0.1 -c unix_socket_directories= -c fsync=on -c synchronous_commit=on \
         -c full_page_writes=on -c shared_preload_libraries=pg_cron -c cron.database_name=$DB_NAME" \
        >/dev/null 2>&1; then
      break
    fi
    tries=$(( tries + 1 ))
    (( tries < 5 )) || { tail -20 "$dir/server.log" >&2 || true; die "could not start PostgreSQL"; }
  done
  echo "$port" >"$dir/port"
  "$PSQL" -X -q -h 127.0.0.1 -p "$port" -U postgres -d postgres -c "CREATE DATABASE $DB_NAME" >/dev/null
}

apply_all() {
  local port="$1" err="$2" file name count=0 args
  if ! psql_db "$port" -f "$SCAFFOLD" >/dev/null 2>"$err"; then
    cat "$err" >&2
    say "the Supabase scaffolding failed to apply"
    return 1
  fi
  while IFS= read -r file; do
    name="$(basename "$file")"
    args=(-1)
    # A migration that opens and commits its own transaction runs as written.
    grep -qiE '^[[:space:]]*BEGIN[[:space:]]*;' "$file" && args=()
    # A shim for a migration that cannot replay on a fresh database runs first.
    [[ -f "$SHIMS/$name" ]] && args+=(-f "$SHIMS/$name")
    args+=(-f "$file")
    if ! psql_db "$port" "${args[@]}" >/dev/null 2>"$err"; then
      cat "$err" >&2
      say "migration $name failed to apply ($count applied before it)"
      return 1
    fi
    count=$(( count + 1 ))
  done < <(LC_ALL=C ls "$MIGRATIONS"/*.sql | LC_ALL=C sort)
  say "applied $count migrations"
}

stop_cluster() {
  local dir="$1"
  [[ -d "$dir/data" ]] && as_pg "$BIN/pg_ctl" -D "$dir/data" -m immediate -w stop >/dev/null 2>&1 || true
  rm -rf "$dir"
}

up() {
  local dir="$1"
  [[ -e "$dir" ]] && die "$dir already exists"
  check_server
  start_cluster "$dir"
  local port; port="$(cat "$dir/port")"
  if ! apply_all "$port" "$dir/apply.err"; then
    stop_cluster "$dir"
    exit 1
  fi
  echo "postgresql://postgres@127.0.0.1:$port/$DB_NAME"
}

case "${1:-}" in
  up)
    [[ -n "${2:-}" ]] || die "usage: db_test.sh up DIR"
    up "$2"
    ;;
  down)
    [[ -n "${2:-}" ]] || die "usage: db_test.sh down DIR"
    stop_cluster "$2"
    ;;
  "")
    dir="$(mktemp -d "${TMPDIR:-/tmp}/poggle-db.XXXXXX")"
    rmdir "$dir"
    trap 'stop_cluster "$dir"' EXIT
    up "$dir" >/dev/null
    ;;
  *)
    die "usage: db_test.sh [up DIR | down DIR]"
    ;;
esac
