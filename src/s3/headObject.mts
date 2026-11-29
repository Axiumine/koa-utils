import { HeadObjectCommand, NotFound, S3Client } from '@aws-sdk/client-s3'

export interface IHeadObjectInput {
	bucket: string
	key: string
}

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
 */
export async function headObject(client: S3Client, input: IHeadObjectInput): Promise<IHeadObjectResult | undefined> {
	const { bucket, key } = input

	const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key })).catch((e: unknown) => {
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
