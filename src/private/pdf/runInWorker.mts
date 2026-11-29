import { Worker } from 'node:worker_threads'

/**
 * Run a script once in a worker thread of its own and resolve the one message it posts. The thread is ended after that
 * message, and everything it allocated, WebAssembly memory included, is gone when the promise settles.
 *
 * @param script
 * @param workerData handed to the script, copied
 * @param timeout milliseconds the thread may take to post its message, counted from its start
 * @throws the error the script throws, or `Error` when it ends without posting anything or takes longer than `timeout`
 */
export async function runInWorker(script: URL, workerData: unknown, timeout: number): Promise<unknown> {
	return await new Promise((resolve, reject) => {
		const worker = new Worker(script, { workerData })
		// what the promise will do once the thread is gone, set by whatever happens first
		let outcome: (() => void) | undefined
		const end = () => {
			worker.terminate().catch(reject)
		}
		const timer = setTimeout(() => {
			outcome ??= () => {
				reject(new Error(`The worker gave no result in ${timeout} ms`))
			}
			end()
		}, timeout)
		worker.once('message', (value: unknown) => {
			outcome = () => {
				resolve(value)
			}
			end()
		})
		worker.once('error', (error: Error) => {
			outcome = () => {
				reject(error)
			}
		})
		worker.once('exit', (code) => {
			clearTimeout(timer)
			if (outcome) outcome()
			else reject(new Error(`The worker stopped without a result (exit code ${code})`))
		})
	})
}
