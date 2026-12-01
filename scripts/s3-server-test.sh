#!/usr/bin/env bash
# Runs the S3 specs against a real S3-compatible server instead of the in-process fake: starts SeaweedFS in
# Docker on a free loopback port, creates the bucket, builds, runs every `s3 ` spec and removes the server.
#
# Needs Docker. The image is pinned by digest and pulled on first use. Arguments go to mocha, which runs with
# --fail-zero --forbid-pending: a run where no spec matched, or a spec skipped itself, fails.
# Usage: yarn test:s3
set -euo pipefail

# chrislusf/seaweedfs 4.55
IMAGE='chrislusf/seaweedfs@sha256:7ca46aeae2f223b37e5d91593c17ab37738eec6df6ab69b48a0487f7643342b9'
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
NAME="koa-utils-s3test-$$"
WORK="$(mktemp -d)"

# Credentials of a server that listens on loopback only and is removed when this script ends.
export S3_TEST_ACCESS_KEY_ID='localtest'
export S3_TEST_SECRET_ACCESS_KEY='localtestsecret'
export S3_TEST_BUCKET='koa-utils-test'
export S3_TEST_REGION='us-east-1'

cleanup() {
	docker rm --force --volumes "$NAME" >/dev/null 2>&1 || true
	rm -rf -- "$WORK"
}
trap cleanup EXIT

command -v docker >/dev/null || {
	echo 's3-server-test: docker is not installed' >&2
	exit 1
}

printf '{"identities":[{"name":"%s","credentials":[{"accessKey":"%s","secretKey":"%s"}],"actions":["Admin","Read","Write","List","Tagging"]}]}' \
	"$S3_TEST_ACCESS_KEY_ID" "$S3_TEST_ACCESS_KEY_ID" "$S3_TEST_SECRET_ACCESS_KEY" >"$WORK/s3.json"
# the server runs as another user and has to read the file
chmod 755 "$WORK"
chmod 644 "$WORK/s3.json"

docker run --detach --name "$NAME" --publish 127.0.0.1::8333 --volume "$WORK/s3.json:/etc/seaweedfs-s3.json:ro" \
	"$IMAGE" server -dir=/data -s3 -s3.config=/etc/seaweedfs-s3.json >/dev/null
PORT="$(docker port "$NAME" 8333/tcp | head -n 1)"
export S3_TEST_ENDPOINT="http://127.0.0.1:${PORT##*:}"

cd "$ROOT"

# The server takes some seconds to answer: creating the bucket is retried until it does.
if ! node --input-type=module --eval '
import { CreateBucketCommand, S3Client } from "@aws-sdk/client-s3"

const { S3_TEST_ENDPOINT, S3_TEST_BUCKET, S3_TEST_REGION, S3_TEST_ACCESS_KEY_ID, S3_TEST_SECRET_ACCESS_KEY } = process.env
const client = new S3Client({
	endpoint: S3_TEST_ENDPOINT,
	region: S3_TEST_REGION,
	forcePathStyle: true,
	credentials: { accessKeyId: S3_TEST_ACCESS_KEY_ID, secretAccessKey: S3_TEST_SECRET_ACCESS_KEY }
})
for (let attempt = 1; ; attempt++) {
	try {
		await client.send(new CreateBucketCommand({ Bucket: S3_TEST_BUCKET }))
		break
	} catch (error) {
		if (attempt === 60) throw error
		await new Promise((resolve) => setTimeout(resolve, 1000))
	}
}
'; then
	echo 's3-server-test: the server did not create the bucket. Its last log lines:' >&2
	docker logs --tail 20 "$NAME" >&2 || true
	exit 1
fi

corepack yarn build
corepack yarn build:tests
corepack yarn mocha --fail-zero --forbid-pending --grep '^s3 ' "$@"
