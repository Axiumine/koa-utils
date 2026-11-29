import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3'

export interface IDeleteObjectInput {
	bucket: string
	key: string
}

/**
 * Delete an object. A key that holds no object is not an error.
 */
export async function deleteObject(client: S3Client, input: IDeleteObjectInput): Promise<void> {
	const { bucket, key } = input

	await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
}
