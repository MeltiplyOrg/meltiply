#!/bin/sh
# Moves a PostgreSQL 18 Compose volume to 19 and keeps the 18 data.
# Usage: upgrade-postgres.sh [docker compose options naming the installation]
set -eu

[ "$#" -gt 0 ] || set -- --env-file .env.selfhost -f compose.selfhost.yml

volume_shell() {
  docker compose "$@" run --rm --no-deps -T --entrypoint sh postgres -s
}

state="$(
  volume_shell "$@" <<'STATE'
if [ -s /var/lib/postgresql/19/docker/PG_VERSION ]; then
  echo upgraded
elif [ -s /var/lib/postgresql/18/docker/PG_VERSION ]; then
  echo pending
else
  echo absent
fi
STATE
)"
case "$state" in
  pending) ;;
  upgraded)
    echo "PostgreSQL 19 data already exists; nothing to do."
    exit 0
    ;;
  *)
    echo "No PostgreSQL 18 data in this installation; check the Compose options." >&2
    exit 1
    ;;
esac

docker compose "$@" stop
volume_shell "$@" <<'PREPARE'
set -eu
cd /var/lib/postgresql
rm -rf 19/upgrading upgrade-socket
install -d -o postgres -g postgres 19 upgrade-socket
PREPARE

server="meltiply-postgres-18-$$"
override="$(mktemp)"
cleanup() {
  docker stop "$server" >/dev/null 2>&1 || true
  docker rm "$server" >/dev/null 2>&1 || true
  rm -f "$override"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
printf 'services:\n  postgres:\n    image: postgres:18.6-alpine\n' >"$override"

socket=/var/lib/postgresql/upgrade-socket
docker compose "$@" -f "$override" run -d --no-deps --name "$server" postgres \
  postgres -c listen_addresses= -c "unix_socket_directories=$socket" >/dev/null
attempt=0
until docker exec "$server" pg_isready -q -h "$socket" -U postgres; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 300 ]; then
    docker logs "$server" >&2
    exit 1
  fi
  sleep 1
done

docker compose "$@" run --rm --no-deps -T --user postgres --entrypoint sh postgres -s <<'UPGRADE'
set -eu
umask 077
root=/var/lib/postgresql
old="$root/18/docker"
new="$root/19/upgrading"

initdb --pgdata="$new" --username=postgres --auth=trust >/dev/null
pg_ctl --pgdata="$new" --wait --log=/tmp/postgres.log \
  --options="-c listen_addresses= -c unix_socket_directories=/tmp" start >/dev/null
pg_dumpall --host="$root/upgrade-socket" --username=postgres --file=/tmp/18.sql
sed '/^CREATE ROLE postgres;$/d' /tmp/18.sql >/tmp/19.sql
psql --host=/tmp --username=postgres --dbname=postgres --no-psqlrc --quiet \
  --set=ON_ERROR_STOP=1 --file=/tmp/19.sql >/dev/null
vacuumdb --host=/tmp --username=postgres --all --analyze --quiet
pg_ctl --pgdata="$new" --wait stop >/dev/null

cp "$old/pg_hba.conf" "$new/pg_hba.conf"
if [ -e "$old/.meltiply-init-complete" ]; then
  cp "$old/.meltiply-init-complete" "$new/"
fi
# A 19 container started before this upgrade leaves an empty data directory.
if [ -d "$root/19/docker" ]; then
  rmdir "$root/19/docker"
fi
mv "$new" "$root/19/docker"
UPGRADE

echo "PostgreSQL 19 is ready. The PostgreSQL 18 data remains in /var/lib/postgresql/18."
echo "Start the installation with 'docker compose ... up -d --wait'."
