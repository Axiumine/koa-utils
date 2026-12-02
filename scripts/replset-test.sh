#!/usr/bin/env bash
# Runs the replica-set specs: a login racing a password reset, against a real one-node MongoDB replica set instead of the
# fake document of `revokeInterleavings.spec.mts`. `mongodb-memory-server` (`MongoMemoryReplSet`) spawns `mongod` as a child
# process on a random loopback port and stops it when the spec ends: no Docker, no published port, nothing left running.
# Only MongoDB is a real server here: the Redis side (sessions, marks, revokes) is the in-memory fake of the specs.
#
# Needs the `mongod` binary. `mongodb-memory-server` downloads it on first use (MONGOMS_VERSION picks the version, the
# library default otherwise) and keeps it in its cache, so the first run needs the network once. The specs print the
# version they ran against. Arguments go to mocha. The run fails when no spec ran or when one was skipped.
#
# Timing: rows 10 and 11a and both controls park the login inside `ensureLoginStamp`, which runs under a 3000 ms deadline
# (`SESSION_STAMP_DEADLINE_MS`), while the whole reset runs (bcrypt cost 14: about 0.6 to 0.7 s measured). On a host several
# times slower the deadline fires, the login answers 500 and the assertion says so: that is a slow host, not a broken
# write-conflict rule.
# Usage: yarn test:replset
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

# Without this variable the specs skip themselves, so `yarn test` and `yarn test:coverage` do not run them. They still start
# a one-node replica set of their own in the default run through `signUp.parallel.mongod.spec.mts`.
export REPLSET_TEST=1

cd "$ROOT"

corepack yarn build
corepack yarn build:tests
corepack yarn mocha --fail-zero --forbid-pending --grep '^replset ' "$@"
