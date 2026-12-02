import type { Sharp } from 'sharp'

const NO_TIMEOUT_WARNING =
	'The installed `sharp` has no `timeout` method (it came in 0.29.2), so the time limit of the image re-encode is not in force. ' +
	'Update `sharp`, and rate limit the uploads meanwhile.'

/**
 * Build a function that puts the time limit on an image pipeline: `sharp` stops the work itself, so the place of the limiter
 * is free again, which a `Promise.race` against a timer would not do (the work would go on in the libuv thread). Measured,
 * it stops the WebP encode and does not stop a JPEG or a PNG output (see docs/code/files.md). `sharp` takes whole seconds
 * from 1 to 3600, so the milliseconds are rounded up: `Math.ceil` and never `Math.floor`, which would turn 1 to 999 into 0,
 * and 0 means no limit.
 *
 * The peer range of `sharp` has no floor, and `timeout` is in `sharp` from 0.29.2 only. Where the method is missing the
 * pipeline is returned as it is, and one warning per function built says that the limit is not in force. The flag of "already
 * warned" lives in the closure, so a spec builds its own function.
 */
export function createLimitTime() {
	let warned = false

	/**
	 * @param image   the pipeline
	 * @param timeout milliseconds, already checked: a whole number from 1 to 3 600 000
	 */
	return (image: Sharp, timeout: number): Sharp => {
		const hasTimeout = typeof (image as Partial<Pick<Sharp, 'timeout'>>).timeout === 'function'
		if (!hasTimeout) {
			if (!warned) {
				warned = true
				console.warn(NO_TIMEOUT_WARNING)
			}
			return image
		}
		return image.timeout({ seconds: Math.ceil(timeout / 1000) })
	}
}

/** The function `reEncode` uses: one per process, so one warning per process */
export const limitTime = createLimitTime()
