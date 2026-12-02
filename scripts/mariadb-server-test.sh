#!/usr/bin/env bash
# Runs the MariaDB data source specs against real servers instead of the in-process fake: starts a MariaDB (LTS) and a
# MySQL 8.4 in Docker on free loopback ports, waits until each answers two `SELECT 1` in a row, builds, runs every
# `mariadb server ` spec and removes both servers.
#
# Needs Docker. Both images are pinned by digest and pulled on first use. Arguments go to mocha.
# Usage: yarn test:mariadb
set -euo pipefail

# mariadb 12.3.4 (the `lts` tag of the image on the day of the pin)
MARIADB_IMAGE='mariadb@sha256:7a6c5d2070f93bb2b233ca818e46dc5ae2f25dd655f794e5216e36dba2d114a3'
# mysql 8.4.13
MYSQL_IMAGE='mysql@sha256:8c233bad33d520a7aae1c1e619c3a9775f4a1ba2d463d692fada04ec7f40be00'
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
MARIADB_NAME="koa-utils-mariadbtest-$$"
MYSQL_NAME="koa-utils-mysqltest-$$"

# The root password of both servers: new on every run, and the servers listen on loopback only and are removed when this
# script ends. It reaches the containers by variable name, never as an argument.
PASSWORD="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
export MARIADB_TEST_DATABASE='koa_utils_test'

cleanup() {
	docker rm --force --volumes "$MARIADB_NAME" "$MYSQL_NAME" >/dev/null 2>&1 || true
}
trap cleanup EXIT

command -v docker >/dev/null || {
	echo 'mariadb-server-test: docker is not installed' >&2
	exit 1
}

# A data directory in memory: nothing is left on disk, and the server starts faster.
MARIADB_ROOT_PASSWORD="$PASSWORD" docker run --detach --name "$MARIADB_NAME" --publish 127.0.0.1::3306 \
	--tmpfs /var/lib/mysql --env MARIADB_ROOT_PASSWORD --env "MARIADB_DATABASE=$MARIADB_TEST_DATABASE" \
	"$MARIADB_IMAGE" >/dev/null
MYSQL_ROOT_PASSWORD="$PASSWORD" docker run --detach --name "$MYSQL_NAME" --publish 127.0.0.1::3306 \
	--tmpfs /var/lib/mysql --env MYSQL_ROOT_PASSWORD --env "MYSQL_DATABASE=$MARIADB_TEST_DATABASE" \
	"$MYSQL_IMAGE" >/dev/null
MARIADB_ADDRESS="$(docker port "$MARIADB_NAME" 3306/tcp | head -n 1)"
MYSQL_ADDRESS="$(docker port "$MYSQL_NAME" 3306/tcp | head -n 1)"
export MARIADB_TEST_PORT="${MARIADB_ADDRESS##*:}"
export MYSQL_TEST_PORT="${MYSQL_ADDRESS##*:}"
export MARIADB_TEST_PASSWORD="$PASSWORD"
export MYSQL_TEST_PASSWORD="$PASSWORD"

cd "$ROOT"

# Each image starts a server for its init scripts and then restarts it, so one answer is not enough: the server counts as
# ready after two `SELECT 1` in a row, one second apart. The probe asks for the public key of the server, which the
# default login of MySQL 8.4 needs (it fills the server's cache of that login, so the spec that shows the cold cache
# flushes it first).
wait_ready() {
	local label="$1" name="$2" port="$3"
	if ! READY_LABEL="$label" READY_PORT="$port" READY_PASSWORD="$PASSWORD" node --input-type=module --eval '
import { createConnection } from "mariadb"

const { READY_LABEL, READY_PORT, READY_PASSWORD } = process.env
const ATTEMPTS = 90
let inARow = 0
let version = ""
for (let attempt = 1; attempt <= ATTEMPTS && inARow < 2; attempt++) {
	try {
		const connection = await createConnection({
			host: "127.0.0.1",
			port: Number(READY_PORT),
			user: "root",
			password: READY_PASSWORD,
			allowPublicKeyRetrieval: true,
			connectTimeout: 3000
		})
		const [row] = await connection.query("SELECT 1 AS one, VERSION() AS version")
		await connection.end()
		version = row.version
		// the driver gives a BIGINT back as a bigint
		inARow = Number(row.one) === 1 ? inARow + 1 : 0
	} catch {
		inARow = 0
	}
	if (inARow < 2) await new Promise((resolve) => setTimeout(resolve, 1000))
}
// the loop above ends after ATTEMPTS attempts whatever each one answered, so no path skips this check
if (inARow < 2) throw new Error(`${READY_LABEL} not ready after ${ATTEMPTS} attempts`)
console.log(`mariadb-server-test: ${READY_LABEL} ${version} is ready`)
'; then
		echo "mariadb-server-test: $label did not answer two SELECT 1 in a row. Its last log lines:" >&2
		docker logs --tail 20 "$name" >&2 || true
		exit 1
	fi
}

wait_ready 'MariaDB' "$MARIADB_NAME" "$MARIADB_TEST_PORT"
wait_ready 'MySQL' "$MYSQL_NAME" "$MYSQL_TEST_PORT"

corepack yarn build
corepack yarn build:tests
# --fail-zero: a run that matches no spec is an error. --forbid-pending: so is a spec that skipped itself, which is what a
# variable that did not reach it would do. Without both, such a run exits 0 and looks green.
corepack yarn mocha --fail-zero --forbid-pending --grep '^mariadb server ' "$@"
