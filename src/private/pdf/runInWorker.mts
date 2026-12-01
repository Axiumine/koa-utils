import { type ResourceLimits, Worker } from 'node:worker_threads'

/**
 * The thread was ended because it hit a limit it was given: `time` is the `timeout`, `memory` is the heap of
 * `resourceLimits`. Both come from the work and not from a bug, so a caller that wants to treat them as an answer about
 * its input tells them apart from every other error here. The text of the message is the same as before this class.
 */
export class WorkerLimitError extends Error {
	readonly limit: 'time' | 'memory'

	constructor(limit: 'time' | 'memory', message: string, options?: ErrorOptions) {
		super(message, options)
		this.limit = limit
	}
}

/**
 * Run a script once in a worker thread of its own and resolve the one message it posts. The thread is ended after that
 * message, and everything it allocated, WebAssembly memory included, is gone when the promise settles.
 *
 * @param script
 * @param workerData handed to the script, copied
 * @param timeout milliseconds the thread may take to post its message, counted from its start
 * @param resourceLimits what the thread may take of the heap of JavaScript (`maxOldGenerationSizeMb`): memory of a
 * WebAssembly module is not part of it
 * @throws {@link WorkerLimitError} when the thread takes longer than `timeout` or needs more of the heap than
 * `resourceLimits` gives it; the error the script throws; `Error` when it ends without posting anything
 */
export async function runInWorker(
	script: URL,
	workerData: unknown,
	timeout: number,
	resourceLimits: ResourceLimits
): Promise<unknown> {
	return await new Promise((resolve, reject) => {
		const worker = new Worker(script, { workerData, resourceLimits })
		// what the promise will do once the thread is gone, set by whatever happens first
		let outcome: (() => void) | undefined
		const end = () => {
			worker.terminate().catch(reject)
		}
		const timer = setTimeout(() => {
			outcome ??= () => {
				reject(new WorkerLimitError('time', `The worker gave no result in ${timeout} ms`))
			}
			end()
		}, timeout)
		worker.once('message', (value: unknown) => {
			outcome = () => {
				resolve(value)
			}
			end()
		})
		worker.once('error', (error: Error & { code?: string }) => {
			outcome = () => {
				// what the thread ran out of is told apart from an error of the script: the one is the file, not a bug
				reject(
					error.code === 'ERR_WORKER_OUT_OF_MEMORY'
						? new WorkerLimitError('memory', 'The worker needs more memory than it may take', { cause: error })
						: error
				)
			}
		})
		worker.once('exit', (code) => {
			clearTimeout(timer)
			if (outcome) outcome()
			else reject(new Error(`The worker stopped without a result (exit code ${code})`))
		})
	})
}
