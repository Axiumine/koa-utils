import { HeadObjectCommand, NotFound, S3Client } from '@aws-sdk/client-s3'
import { abortOptions } from '@private/s3/abortOptions.mjs'
import { sendArguments } from '@private/s3/sendArguments.mjs'

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ signal: maybeSignal }` */
export interface IHeadObjectInput {
	bucket: string
	key: string
	/** aborts the call when it aborts: the request and the retries of it */
	signal?: AbortSignal | undefined
	/**
	 * milliseconds the whole call may take, counted from the moment it is made: a whole number from 1 to 2147483647. After
	 * that the call rejects with an `AbortError`. Not the same as the `socketTimeout` of the client, which counts silence
	 */
	timeoutMs?: number | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

export interface IHeadObjectResult {
	/** size in bytes */
	size: number
	contentType: string | undefined
}

/**
 * Size and content type of an object, `undefined` when the service answers 404. A HEAD answer has no body, so a missing
 * bucket looks the same as a missing object.
 *
 * Throws when the answer has no size, so that a caller that checks the size never reads an unknown one as small.
 *
 * An abort (`signal`, `timeoutMs`) rejects with the `AbortError` of the SDK; it is never read as an absent object.
 *
 * @throws TypeError for a `timeoutMs` that is not a whole number from 1 to 2147483647, before anything is sent, and the
 * errors of the SDK
 */
export async function headObject(client: S3Client, input: IHeadObjectInput): Promise<IHeadObjectResult | undefined> {
	const { bucket, key } = input

	const head = await client
		.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), ...sendArguments(abortOptions(input)))
		.catch((e: unknown) => {
			if (e instanceof NotFound) return undefined
			throw e
		})
	if (head === undefined) return undefined

	const { ContentLength, ContentType } = head
	if (ContentLength === undefined) {
		throw new Error('The storage service did not report the object size')
	}
	return { size: ContentLength, contentType: ContentType }
}
