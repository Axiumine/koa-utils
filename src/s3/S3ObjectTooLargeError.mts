/**
 * An object bigger than the limit given to `getObjectToFile`.
 */
export class S3ObjectTooLargeError extends Error {
	/** the limit in bytes */
	readonly maxBytes: number

	constructor(maxBytes: number) {
		super(`Object size exceeds the limit of ${maxBytes} bytes`)
		this.name = 'S3ObjectTooLargeError'
		this.maxBytes = maxBytes
	}
}
