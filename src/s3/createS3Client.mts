import { S3Client } from '@aws-sdk/client-s3'
import { assertWholeNumber } from '@private/files/assertWholeNumber.mjs'

const LONGEST_DELAY = 2_147_483_647

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ forcePathStyle: maybeValue }` */
export interface IS3ClientOptions {
	/** URL of the service. Cloudflare R2: `https://<account>.r2.cloudflarestorage.com`, EU: `https://<account>.eu.r2.cloudflarestorage.com` */
	endpoint: string
	/** Cloudflare R2: `auto` */
	region: string
	accessKeyId: string
	secretAccessKey: string
	/** `true` (default): `https://host/bucket/key`. `false`: `https://bucket.host/key` */
	forcePathStyle?: boolean | undefined
	/** milliseconds to open a connection. Default 10 000 */
	connectionTimeout?: number | undefined
	/** milliseconds a connection may stay silent, while sending, waiting or receiving. Default 60 000 */
	socketTimeout?: number | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

/**
 * Client for S3-compatible storage with static credentials.
 *
 * Checksums are sent and checked only where an operation requires them: not every S3-compatible service takes the ones
 * the SDK adds by default, and a presigned PUT URL would carry the checksum of an empty body.
 *
 * A service that does not connect, or goes silent in the middle of an answer, fails the request instead of leaving it
 * pending. The SDK tries a request that got no answer again, three attempts in all.
 *
 * @throws TypeError for a timeout that is not a whole number of milliseconds
 */
export function createS3Client(options: IS3ClientOptions): S3Client {
	const { endpoint, region, accessKeyId, secretAccessKey, forcePathStyle = true } = options
	const { connectionTimeout = 10_000, socketTimeout = 60_000 } = options
	assertWholeNumber(connectionTimeout, 'connectionTimeout', LONGEST_DELAY)
	assertWholeNumber(socketTimeout, 'socketTimeout', LONGEST_DELAY)

	return new S3Client({
		endpoint,
		region,
		credentials: { accessKeyId, secretAccessKey },
		forcePathStyle,
		requestHandler: { connectionTimeout, socketTimeout },
		requestChecksumCalculation: 'WHEN_REQUIRED',
		responseChecksumValidation: 'WHEN_REQUIRED'
	})
}
