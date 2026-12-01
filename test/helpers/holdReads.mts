import { promises as fsp } from 'node:fs'
import sinon from 'sinon'

/**
 * Park every `reEncode` at its first step: `fs.promises.readFile` waits for `release()`. `started` = calls that got a turn
 * from the limiter, since the read is the first thing a turn does. Caller owns `sinon.restore()`. Caller also calls
 * `release()` in `afterEach`: parked turns never freed would starve every later spec, the limiter is process-wide.
 */
export function holdReads() {
	// bind before the stub → real read stays reachable
	const original = fsp.readFile.bind(fsp) as (file: string) => Promise<Buffer>
	let release = () => {}
	const gate = new Promise<void>((resolve) => {
		release = resolve
	})
	const started: string[] = []

	// cast: fake takes the 1 arg `reEncode` passes, real overloads are wider
	sinon.stub(fsp, 'readFile').callsFake((async (file: string) => {
		started.push(file)
		await gate
		return original(file)
	}) as never)

	return { started, release }
}

/** Poll until `check` holds. Fail after `ms`: a limiter that never refuses would hang the spec for ever otherwise. */
export async function until(check: () => boolean, ms = 5000) {
	const end = Date.now() + ms
	while (!check()) {
		if (Date.now() > end) throw new Error('until: condition not reached')
		await new Promise((resolve) => setTimeout(resolve, 5))
	}
}
