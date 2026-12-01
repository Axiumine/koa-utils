// runInWorker: real worker threads, scripts written per test.
import { runInWorker, WorkerLimitError } from '@private/pdf/runInWorker.mjs'
import { expect } from 'chai'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import sinon from 'sinon'

const LIMIT = 10_000
// no limit on the heap that matter for the specs that do not test it
const HEAP = { maxOldGenerationSizeMb: 512 }

describe('runInWorker', () => {
	let dir: string

	const script = (body: string) => {
		const file = path.join(dir, 'worker.mjs')
		writeFileSync(file, `import { parentPort, workerData, threadId } from 'node:worker_threads'\n${body}\n`)
		return pathToFileURL(file)
	}

	const failure = async (run: Promise<unknown>) => {
		try {
			await run
		} catch (e) {
			return e as Error
		}
		return expect.fail('expected a rejection')
	}

	beforeEach(() => {
		dir = mkdtempSync(path.join(os.tmpdir(), 'run-worker-'))
	})

	afterEach(() => {
		sinon.restore()
		rmSync(dir, { recursive: true, force: true })
	})

	it('resolves what the script posts, run in another thread with the data given', async () => {
		const result = await runInWorker(script('parentPort.postMessage({ got: workerData, threadId })'), { n: 1 }, LIMIT, HEAP)

		expect(result).to.have.property('threadId').that.is.greaterThan(0)
		expect(result).to.have.deep.property('got', { n: 1 })
	})

	it('rejects with the error the script throws', async () => {
		const err = await failure(runInWorker(script("throw new Error('broken input')"), null, LIMIT, HEAP))

		expect(err.message).to.equal('broken input')
		// bug of script, not limit → caller must not read it as answer about input
		expect(err).to.not.be.instanceOf(WorkerLimitError)
	})

	it('rejects when the script ends without a result', async () => {
		const err = await failure(runInWorker(script('process.exitCode = 3'), null, LIMIT, HEAP))

		expect(err.message).to.equal('The worker stopped without a result (exit code 3)')
		expect(err).to.not.be.instanceOf(WorkerLimitError)
	})

	// not ended → limit end it later, same answer → clock tell the 2 apart
	it('ends a thread that stays busy after its answer, without waiting for the limit', async () => {
		const started = performance.now()
		const result = await runInWorker(script('setInterval(() => {}, 1000)\nparentPort.postMessage(7)'), null, LIMIT, HEAP)

		expect(result).to.equal(7)
		expect(performance.now() - started).to.be.lessThan(LIMIT)
	})

	it('leaves no timer behind', async () => {
		const set = sinon.spy(globalThis, 'setTimeout')
		const cleared = sinon.spy(globalThis, 'clearTimeout')

		await runInWorker(script('parentPort.postMessage(1)'), null, 54_321, HEAP)

		const timer = set.getCalls().find((call) => call.args[1] === 54_321)?.returnValue
		expect(timer).to.not.equal(undefined)
		expect(cleared.calledWith(timer)).to.equal(true)
	})

	it('ends a thread that takes longer than the limit', async () => {
		const err = await failure(runInWorker(script('for (;;) {}'), null, 100, HEAP))

		expect(err.message).to.equal('The worker gave no result in 100 ms')
		expect(err).to.be.instanceOf(WorkerLimitError)
		expect((err as WorkerLimitError).limit).to.equal('time')
	})

	// limits read back from inside the thread → no stub can fake them
	it('starts the thread with the limits it is given', async () => {
		const result = await runInWorker(
			script("import { resourceLimits } from 'node:worker_threads'\nparentPort.postMessage(resourceLimits)"),
			null,
			LIMIT,
			{ maxOldGenerationSizeMb: 48 }
		)

		expect(result).to.have.property('maxOldGenerationSizeMb', 48)
	})

	describe('a thread that needs more of the heap than its limit', () => {
		// script written at call time: `dir` exists only inside a spec
		const hungry = () => script('const kept = []\nfor (;;) kept.push(new Array(100_000).fill(kept.length))')

		it('rejects with an error that says so, and keeps the error of the thread as its cause', async () => {
			const err = await failure(runInWorker(hungry(), null, 60_000, { maxOldGenerationSizeMb: 24 }))

			expect(err.message).to.equal('The worker needs more memory than it may take')
			expect(err).to.be.instanceOf(WorkerLimitError)
			expect((err as WorkerLimitError).limit).to.equal('memory')
			expect(err.cause).to.be.instanceOf(Error)
			expect((err.cause as Error & { code: string }).code).to.equal('ERR_WORKER_OUT_OF_MEMORY')
		})
	})

	it('leaves an error of the script as it is: no wrapping, no cause', async () => {
		const err = await failure(runInWorker(script("throw new Error('broken input')"), null, LIMIT, { maxOldGenerationSizeMb: 24 }))

		expect(err.message).to.equal('broken input')
		expect(err.cause).to.equal(undefined)
	})
})
