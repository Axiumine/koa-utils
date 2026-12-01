import { S3Client } from '@aws-sdk/client-s3'
import { assertWholeNumber } from '@private/files/assertWholeNumber.mjs'
import { assertKnownKeys } from '@private/lib/assertKnownKeys.mjs'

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
	/**
	 * milliseconds a connection may stay silent, while sending, waiting or receiving. Default 60 000. It counts silence, not
	 * the whole transfer: a peer that trickles the bytes it sends, the body of a download most of all, keeps the call open.
	 * `timeoutMs` of a call bounds the whole call
	 */
	socketTimeout?: number | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

// a Record, so that a new option of the interface does not compile until it is listed here, and is not refused as unknown
const KNOWN_OPTIONS: Record<keyof IS3ClientOptions, true> = {
	endpoint: true,
	region: true,
	accessKeyId: true,
	secretAccessKey: true,
	forcePathStyle: true,
	connectionTimeout: true,
	socketTimeout: true
}

/**
 * Client for S3-compatible storage with static credentials.
 *
 * Checksums are sent and checked only where an operation requires them: not every S3-compatible service takes the ones
 * the SDK adds by default, and a presigned PUT URL would carry the checksum of an empty body.
 *
 * A service that does not connect, or goes silent in the middle of an answer, fails the request instead of leaving it
 * pending. The SDK tries a request that got no answer again, three attempts in all, when it can send the request again: a
 * request without a body, or `putObject` with a string or bytes body. `putObject` with a file stream is tried once, so a
 * silent service fails it after one `socketTimeout`.
 *
 * Nothing here limits the time of a whole call: a service that trickles the bytes it sends (the body of a download,
 * `getObjectToFile`: the size of the object bounds it, not the time) is never silent for `socketTimeout`. The deadline of a
 * whole call is a field of its input: `putObject`, `headObject`, `deleteObject` and `getObjectToFile` take `timeoutMs` and
 * `signal`. An upload is bounded by the size of its body: a service that reads it slowly leaves the sender silent and the
 * call times out.
 *
 * The options are a closed set: no other setting of the SDK passes through, and a key that is not listed above (a
 * misspelt `forcePathstyle` or `socketTimout`, say) is refused instead of leaving the default in force without a word.
 *
 * @throws TypeError for options that are not an object, for a key that is not an option, and for a timeout that is not a
 * whole number of milliseconds
 */
export function createS3Client(options: IS3ClientOptions): S3Client {
	assertKnownKeys(options, Object.keys(KNOWN_OPTIONS), 'options')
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
