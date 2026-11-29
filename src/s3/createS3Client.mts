import { S3Client } from '@aws-sdk/client-s3'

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
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

/**
 * Client for S3-compatible storage with static credentials.
 *
 * Checksums are sent and checked only where an operation requires them: not every S3-compatible service takes the ones
 * the SDK adds by default, and a presigned PUT URL would carry the checksum of an empty body.
 */
export function createS3Client(options: IS3ClientOptions): S3Client {
	const { endpoint, region, accessKeyId, secretAccessKey, forcePathStyle = true } = options

	return new S3Client({
		endpoint,
		region,
		credentials: { accessKeyId, secretAccessKey },
		forcePathStyle,
		requestChecksumCalculation: 'WHEN_REQUIRED',
		responseChecksumValidation: 'WHEN_REQUIRED'
	})
}
