import type { Readable } from 'node:stream'

import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ cacheControl: maybeValue }` */
export interface IPutObjectInput {
	bucket: string
	key: string
	/** the bytes, or a file stream (`fs.createReadStream`): the length of any other stream is unknown and refused */
	body: Uint8Array | string | Readable
	contentType: string
	/** value of the `Cache-Control` header the object is served with */
	cacheControl?: string | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

/**
 * Store an object. An object already at that key is replaced.
 */
export async function putObject(client: S3Client, input: IPutObjectInput): Promise<void> {
	const { bucket, key, body, contentType, cacheControl } = input

	await client.send(
		new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType, CacheControl: cacheControl })
	)
}
