// probe for 'uncaughtException'. Mocha own listener fail the running spec → swap it for the window, put it back after.
// Spec that prove "no error escape to the process" call capture() first, restore() in finally, then read errors

export interface IUncaughtCapture {
	// every error that reached the process while the probe was on
	readonly errors: unknown[]
	restore: () => void
}

export function captureUncaught(): IUncaughtCapture {
	const errors: unknown[] = []
	const previous = process.listeners('uncaughtException')
	process.removeAllListeners('uncaughtException')
	process.on('uncaughtException', (error) => void errors.push(error))
	return {
		errors,
		restore: () => {
			process.removeAllListeners('uncaughtException')
			for (const listener of previous) process.on('uncaughtException', listener)
		}
	}
}
