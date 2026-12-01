#!/usr/bin/env bash
#
# koa-utils — lockfile source allow-list.
#
# Prints every line of a Yarn 4 lockfile that mentions `resolution:` but is not one of the three kinds of
# resolution the repository's lockfile holds, and exits 1 when there is at least one. Exit 0 means every
# resolution is allowed; exit 2 means a usage or read error. An allow-list, not a deny-list: a new kind of
# source (`exec:`, `file:`, `link:`, `portal:`, a git or `https://` URL, a patch over anything but a registry
# package, a flow-style entry written on one line) is refused until the owner widens the list on purpose.
#
# Allowed:
#   - a registry package:                 resolution: "name@npm:1.2.3"  (scoped names too)
#   - the root workspace:                 resolution: "name@workspace:."
#   - a Yarn built-in compat patch over a registry package:
#                                         resolution: "name@patch:name@npm%3A1.2.3#optional!builtin<compat/name>::version=1.2.3&hash=abc123"
#
# Reads the file named by the only argument, or standard input when there is no argument.
# Called by .githooks/pre-commit on the staged lockfile (read from the index) and by every CI job that
# installs, before `yarn install`: an entry that runs code does so during the install, so a check placed
# after it would prove nothing.

set -euo pipefail

if [ "$#" -gt 1 ]; then
	echo "usage: check-lockfile-sources.sh [yarn.lock]   (no argument: read standard input)" >&2
	exit 2
fi
if [ "$#" -eq 1 ]; then
	if [ ! -f "$1" ] || [ ! -r "$1" ]; then
		echo "check-lockfile-sources: cannot read $1" >&2
		exit 2
	fi
	LOCK="$(< "$1")"
else
	LOCK="$(cat)"
fi

NAME='(@[A-Za-z0-9._~-]+/)?[A-Za-z0-9._~-]+'
VERSION='[A-Za-z0-9.+-]+'
NPM="^[[:space:]]+resolution: \"${NAME}@npm:${VERSION}\"\$"
WORKSPACE="^[[:space:]]+resolution: \"${NAME}@workspace:\\.\"\$"
PATCH="^[[:space:]]+resolution: \"${NAME}@patch:${NAME}@npm%3A${VERSION}#optional!builtin<compat/[A-Za-z0-9._-]+>::version=${VERSION}&hash=[0-9a-f]+\"\$"

# Every line that names a resolution, whatever its layout. No pipes: grep reads here-strings.
RESOLUTIONS="$(grep -E 'resolution:' <<< "$LOCK" || true)"
OFF_REGISTRY="$(grep -vE "${NPM}|${WORKSPACE}|${PATCH}" <<< "$RESOLUTIONS" || true)"

if [ -n "$OFF_REGISTRY" ]; then
	printf '%s\n' "$OFF_REGISTRY"
	exit 1
fi
exit 0
