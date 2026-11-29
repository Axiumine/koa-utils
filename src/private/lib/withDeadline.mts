/** The longest delay a Node.js timer takes: a longer one fires at once. */
const LONGEST_DELAY = 2_147_483_647

/**
 * `work`, or a rejection when it has not settled after `milliseconds`. For a library call that can stay pending for
 * ever. The work itself is not stopped: what it does later is ignored.
 *
 * @param work         the pending call
 * @param milliseconds how long to wait
 * @param message      message of the error thrown when the time is over
 */
export async function withDeadline<T>(work: Promise<T>, milliseconds: number, message: string): Promise<T> {
	let timer: NodeJS.Timeout | undefined
	const late = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(
			() => {
				reject(new Error(message))
			},
			Math.min(milliseconds, LONGEST_DELAY)
		)
	})
	try {
		return await Promise.race([work, late])
	} finally {
		clearTimeout(timer)
	}
}
