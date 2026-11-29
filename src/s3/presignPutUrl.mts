import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { assertWholeNumber } from '@private/files/assertWholeNumber.mjs'

// longest life of a Signature Version 4 presigned URL: 7 days
const MAX_EXPIRES_IN = 604_800

export interface IPresignPutUrlInput {
	bucket: string
	key: string
	/** `Content-Type` the upload must send */
	contentType: string
	/** exact size of the upload in bytes, sent as `Content-Length` */
	contentLength: number
	/** life of the URL in seconds, at most 604800 */
	expiresIn: number
}

/**
 * URL that lets its holder PUT one object, with the content type and the content length signed into it. A service that
 * checks the signature refuses a request that sends another value of either header. The URL does not limit how many
 * times it is used before it expires.
 *
 * Use a client from `createS3Client`: one with the default checksum settings of the SDK signs the checksum of an empty
 * body into the URL.
 *
 * @throws TypeError for an empty content type, or a length or life that is not a whole number in range
 */
export async function presignPutUrl(client: S3Client, input: IPresignPutUrlInput): Promise<string> {
	const { bucket, key, contentType, contentLength, expiresIn } = input
	// a header with no value is left out of the signature, which would let the upload send any value
	if (!contentType) throw new TypeError('Invalid contentType: expected a non-empty string')
	assertWholeNumber(contentLength, 'contentLength')
	assertWholeNumber(expiresIn, 'expiresIn', MAX_EXPIRES_IN)

	const command = new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType, ContentLength: contentLength })

	// the presigner leaves content-type out of the signature unless it is named here; content-length is signed without that
	return await getSignedUrl(client, command, { expiresIn, signableHeaders: new Set(['content-type']) })
}
