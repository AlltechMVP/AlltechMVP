#!/usr/bin/env bash
# Self-contained loopback PostgreSQL. All passwords are ephemeral.
set -euo pipefail
umask 077
unset PGUSER PGSERVICE PGSERVICEFILE PGOPTIONS PGHOSTADDR
root=$(mktemp -d)
export PGPORT=$(python -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
export PGPASSWORD=$(python -c 'import secrets; print(secrets.token_urlsafe(32))')
cleanup(){
  if [[ -e "$root/db/postmaster.pid" ]]; then pg_ctl -D "$root/db" -m fast stop >/dev/null || return; fi
  rm -rf -- "$root"
}
trap cleanup EXIT
initdb -D "$root/db" --auth=scram-sha-256 --pwfile=<(printf '%s\n' "$PGPASSWORD") >/dev/null
pg_ctl -D "$root/db" -o "-c unix_socket_directories='' -c password_encryption=scram-sha-256 -p $PGPORT -h 127.0.0.1" -l "$root/log" start >/dev/null
OFFICE_PASSWORD_QA=yes python -u "$(dirname "$0")/placement_concurrency.py"
