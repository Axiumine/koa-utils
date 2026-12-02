#!/usr/bin/env bash
# Runs the `redis ` specs against a real Redis server instead of the fakes: starts Redis in Docker on a free loopback port
# with an ACL file (one user per role of the table in docs/security.md, plus users that lack one command), waits until it
# answers PING, builds, runs every `redis ` spec and removes the server.
#
# Needs Docker. The image is pinned by digest and pulled on first use. Arguments go to mocha.
# Not in hooks, not in CI.
# Usage: yarn test:redis
set -euo pipefail

# redis 8.10.3
IMAGE='redis@sha256:1f88291b4c57bdf249f02eb085a8669889b2d2954e91d4de5118a5da6b78dd53'
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
NAME="koa-utils-redistest-$$"
WORK="$(mktemp -d)"

# Password of every user of a server that listens on loopback only and is removed when this script ends.
export REDIS_TEST_PASSWORD='localtestredis'
export REDIS_TEST_HOST='127.0.0.1'
# The prefix the ACL patterns below name; the spec sets REDIS_KEY to it as well.
PREFIX='redistest:'
KEYS="~${PREFIX}access:* ~${PREFIX}refresh:* ~${PREFIX}stamp:*"
LOGIN='+multi +exec +hset +expire +del +setnx +get'

# An environment file in the folder of the run must not turn TLS, a cluster, the offline queue or a timeout on or off for
# the specs: dotenv never overrides a variable that is already set, so each one is set here to the documented default.
export REDIS_KEY="$PREFIX"
export REDIS_TLS='false'
export REDIS_IS_CLUSTER='0'
export REDIS_OFFLINE_QUEUE='true'
export REDIS_COMMAND_TIMEOUT='5000'
export REDIS_CONNECT_TIMEOUT='30000'
export REDIS_USERNAME=''
export REDIS_PASSWORD=''

cleanup() {
	docker rm --force --volumes "$NAME" >/dev/null 2>&1 || true
	rm -rf -- "$WORK"
}
trap cleanup EXIT

command -v docker >/dev/null || {
	echo 'redis-server-test: docker is not installed' >&2
	exit 1
}

# One user per role of the table "Give the Redis user the new commands" in docs/security.md, then the users the specs use to
# see what a missing command does. nomulti and noexec are the login row minus MULTI or EXEC (they lack HGET as well, which the
# login row never had); nohget is the logout row minus HGET; logoutnomulti and logoutnoexec are the logout row minus MULTI or
# EXEC, so HGET and DEL are allowed to them and the spec can tell which DEL ended a session.
cat >"$WORK/users.acl" <<EOF
user default off
user admin on >${REDIS_TEST_PASSWORD} ~* &* +@all
user res on >${REDIS_TEST_PASSWORD} ${KEYS} +hgetall +get
user login on >${REDIS_TEST_PASSWORD} ${KEYS} ${LOGIN}
user refresh on >${REDIS_TEST_PASSWORD} ${KEYS} ${LOGIN} +hgetall
user logout on >${REDIS_TEST_PASSWORD} ${KEYS} +hget +multi +exec +del
user revoker on >${REDIS_TEST_PASSWORD} ~${PREFIX}stamp:* +setex
user nomulti on >${REDIS_TEST_PASSWORD} ${KEYS} +exec +hset +expire +del +setnx +get
user noexec on >${REDIS_TEST_PASSWORD} ${KEYS} +multi +hset +expire +del +setnx +get
user nohget on >${REDIS_TEST_PASSWORD} ${KEYS} +multi +exec +del
user logoutnomulti on >${REDIS_TEST_PASSWORD} ${KEYS} +hget +exec +del
user logoutnoexec on >${REDIS_TEST_PASSWORD} ${KEYS} +hget +multi +del
EOF
# the server runs as another user and has to read the file
chmod 755 "$WORK"
chmod 644 "$WORK/users.acl"

docker run --detach --name "$NAME" --publish 127.0.0.1::6379 --volume "$WORK/users.acl:/etc/redis/users.acl:ro" \
	"$IMAGE" redis-server --aclfile /etc/redis/users.acl --save '' --appendonly no --maxmemory-policy noeviction >/dev/null
PORT="$(docker port "$NAME" 6379/tcp | head -n 1)"
export REDIS_TEST_PORT="${PORT##*:}"
# The singleton `redisClient` is only created, never connected, by the in-process specs; it is given the admin URL so that
# an import under this script never points it at another server.
export REDIS_URL="redis://admin:${REDIS_TEST_PASSWORD}@${REDIS_TEST_HOST}:${REDIS_TEST_PORT}"

cd "$ROOT"

# The server takes a moment to answer: PING is retried, on a new client each time, until it does. The client does not
# reconnect by itself here, so an attempt against a server that is not up yet fails at once instead of waiting for ever.
if ! node --input-type=module --eval '
import { createClient } from "redis"

for (let attempt = 1; ; attempt++) {
	const client = createClient({ url: process.env.REDIS_URL, socket: { reconnectStrategy: false } })
	client.on("error", () => {})
	try {
		await client.connect()
		await client.ping()
		await client.close()
		break
	} catch (error) {
		try {
			client.destroy()
		} catch {}
		if (attempt === 60) throw error
		await new Promise((resolve) => setTimeout(resolve, 1000))
	}
}
'; then
	echo 'redis-server-test: the server did not answer PING. Its last log lines:' >&2
	docker logs --tail 20 "$NAME" >&2 || true
	exit 1
fi

corepack yarn build
corepack yarn build:tests
# --fail-zero: a run where no spec matches is red. --forbid-pending: a spec that skips itself (the variables did not reach
# it) is red. Without them either run would exit 0 and look green.
corepack yarn mocha --fail-zero --forbid-pending --grep '^redis ' "$@"
