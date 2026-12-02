import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { abortOptions } from '@private/s3/abortOptions.mjs'
import { sendArguments } from '@private/s3/sendArguments.mjs'

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ signal: maybeSignal }` */
export interface IDeleteObjectInput {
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

/**
 * Delete an object. A key that holds no object is not an error.
 *
 * An abort (`signal`, `timeoutMs`) rejects with the `AbortError` of the SDK. A request that was aborted may or may not have
 * reached the service: the object can be gone.
 *
 * @throws TypeError for a `timeoutMs` that is not a whole number from 1 to 2147483647, before anything is sent, and the
 * errors of the SDK
 */
export async function deleteObject(client: S3Client, input: IDeleteObjectInput): Promise<void> {
	const { bucket, key } = input

	await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), ...sendArguments(abortOptions(input)))
}
