/**
 * A gate that lets at most `size` tasks run at once. The others wait, first come first served.
 *
 * @param size
 * @param refusal message of the `Error` a call gets when the line is as long as it accepts
 * @returns runs a task when a place is free and resolves what the task resolves. With `maxWaiting`, a call that finds that
 * many already waiting is rejected at once and its task never runs; without it the line has no limit
 */
export function createLimiter(size: number, refusal = 'Too many calls are waiting for a turn') {
	let free = size
	const waiting: (() => void)[] = []

	return async function inTurn<T>(task: () => Promise<T>, maxWaiting = Number.POSITIVE_INFINITY): Promise<T> {
		if (free > 0) free--
		else {
			if (waiting.length >= maxWaiting) throw new Error(refusal)
			await new Promise<void>((resolve) => {
				waiting.push(resolve)
			})
		}
		try {
			return await task()
		} finally {
			// the place goes to the next in line, or back to the free ones
			const next = waiting.shift()
			if (next === undefined) free++
			else next()
		}
	}
}
