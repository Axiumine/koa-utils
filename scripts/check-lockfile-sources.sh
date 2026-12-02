#!/usr/bin/env bash
#
# koa-utils — lockfile source allow-list.
#
# Prints every `resolution` line of a Yarn 4 lockfile that is not one of the three kinds of resolution the
# repository's lockfile holds, and exits 1 when there is at least one. Exit 0 means every resolution line is
# allowed; exit 2 means a usage or read error. An allow-list, not a deny-list: a new kind of source (`exec:`,
# `file:`, `link:`, `portal:`, a git or `https://` URL, a patch over anything but a registry package) is refused
# until the owner widens the list on purpose.
#
# Allowed:
#   - a registry package:                 resolution: "name@npm:1.2.3"  (scoped names too)
#   - the root workspace:                 resolution: "name@workspace:."
#   - a Yarn built-in compat patch over a registry package:
#                                         resolution: "name@patch:name@npm%3A1.2.3#optional!builtin<compat/name>::version=1.2.3&hash=abc123"
#
# What a text check can see: every line where a `resolution` key starts the line or follows `{` or `,` (Yarn's
# own block layout, a flow-style entry on one line, a quoted key, a space before the colon), compared byte by
# byte (LC_ALL=C), so a byte that is not valid UTF-8 cannot hide a line. It cannot see a key spelled with a YAML
# escape. A lockfile that is not in the exact layout Yarn writes is refused by `yarn install --immutable` in CI
# (YN0028) before anything is fetched or linked; the local hook has only this script.
#
# Reads the file named by the only argument, or standard input when there is no argument.
# Called by .githooks/pre-commit on the staged lockfile (read from the index) and, before `yarn install`, by
# the jobs of ci.yml, qodana.yml and mutation.yml that install: an entry that runs code does so during the
# install, so a check placed after it would prove nothing. release.yml (the owner's file) does not call it.

set -euo pipefail
export LC_ALL=C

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
KEY="(^|[{,])[[:space:]]*[\"']?resolution[\"']?[[:space:]]*:"

# grep status: 0 lines printed, 1 none, anything else an error. Only 1 is "nothing found"; an error exits 2.
# -a: read every byte as text, so no line is dropped as binary. No pipes: grep reads here-strings.
RC=0
RESOLUTIONS="$(grep -aE "$KEY" <<< "$LOCK")" || RC=$?
if [ "$RC" -gt 1 ]; then
	echo "check-lockfile-sources: grep failed (status $RC)" >&2
	exit 2
fi
RC=0
OFF_REGISTRY="$(grep -avE "${NPM}|${WORKSPACE}|${PATCH}" <<< "$RESOLUTIONS")" || RC=$?
if [ "$RC" -gt 1 ]; then
	echo "check-lockfile-sources: grep failed (status $RC)" >&2
	exit 2
fi

if [ -n "$OFF_REGISTRY" ]; then
	printf '%s\n' "$OFF_REGISTRY"
	exit 1
fi
exit 0
