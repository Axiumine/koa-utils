// Stand-in for Worker of node:worker_threads. Spec drive thread by hand: answer, fail, quit → no real thread, no wait.
// Real thread: test/private/glb/runSanitiseGlb.spec.mts, test/files/sanitiseGlb.spec.mts
import { EventEmitter } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import threads, { type WorkerOptions } from 'node:worker_threads'
import sinon from 'sinon'

export class FakeWorker extends EventEmitter {
	readonly script: URL
	readonly options: WorkerOptions
	terminated = false

	constructor(script: URL, options: WorkerOptions) {
		super()
		this.script = script
		this.options = options
	}

	// thread posts its 1 message
	answer(value: unknown): void {
		this.emit('message', value)
	}

	// thread throws: 'error' then 'exit' with code 1, like real thread
	fail(error: Error): void {
		this.emit('error', error)
		this.emit('exit', 1)
	}

	// thread ends w/o message
	quit(code: number): void {
		this.emit('exit', code)
	}

	// runInWorker call it after message or at deadline → thread ends, 'exit' follows
	terminate(): Promise<number> {
		this.terminated = true
		queueMicrotask(() => this.emit('exit', 1))
		return Promise.resolve(1)
	}
}

export interface IFakeWorkers {
	/** every thread started, in order */
	workers: FakeWorker[]
	/** wait until `count` threads started. Fail loud after 5 s, never hang */
	started(count: number): Promise<void>
}

/** Replace Worker. Undo: `sinon.restore()` then `syncBuiltinESMExports()`. */
export function fakeWorkers(): IFakeWorkers {
	const workers: FakeWorker[] = []
	sinon.stub(threads, 'Worker').callsFake(((script: URL, options: WorkerOptions) => {
		const worker = new FakeWorker(script, options)
		workers.push(worker)
		return worker
	}) as never)
	syncBuiltinESMExports()
	return {
		workers,
		async started(count) {
			const deadline = Date.now() + 5000
			while (workers.length < count) {
				if (Date.now() > deadline) throw new Error(`only ${workers.length} of ${count} threads started`)
				await new Promise((resolve) => setImmediate(resolve))
			}
		}
	}
}
