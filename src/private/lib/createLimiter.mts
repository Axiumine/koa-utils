/**
 * A gate that lets at most `size` tasks run at once. The others wait, first come first served.
 *
 * @param size
 * @returns runs a task when a place is free and resolves what the task resolves
 */
export function createLimiter(size: number) {
	let free = size
	const waiting: (() => void)[] = []

	return async function inTurn<T>(task: () => Promise<T>): Promise<T> {
		if (free > 0) free--
		else {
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
