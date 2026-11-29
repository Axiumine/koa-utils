// runInWorker: real worker threads, scripts written per test.
import { runInWorker } from '@private/pdf/runInWorker.mjs'
import { expect } from 'chai'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import sinon from 'sinon'

const LIMIT = 10_000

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
		const result = await runInWorker(script('parentPort.postMessage({ got: workerData, threadId })'), { n: 1 }, LIMIT)

		expect(result).to.have.property('threadId').that.is.greaterThan(0)
		expect(result).to.have.deep.property('got', { n: 1 })
	})

	it('rejects with the error the script throws', async () => {
		const err = await failure(runInWorker(script("throw new Error('broken input')"), null, LIMIT))

		expect(err.message).to.equal('broken input')
	})

	it('rejects when the script ends without a result', async () => {
		const err = await failure(runInWorker(script('process.exitCode = 3'), null, LIMIT))

		expect(err.message).to.equal('The worker stopped without a result (exit code 3)')
	})

	// not ended → limit end it later, same answer → clock tell the 2 apart
	it('ends a thread that stays busy after its answer, without waiting for the limit', async () => {
		const started = performance.now()
		const result = await runInWorker(script('setInterval(() => {}, 1000)\nparentPort.postMessage(7)'), null, LIMIT)

		expect(result).to.equal(7)
		expect(performance.now() - started).to.be.lessThan(LIMIT)
	})

	it('leaves no timer behind', async () => {
		const set = sinon.spy(globalThis, 'setTimeout')
		const cleared = sinon.spy(globalThis, 'clearTimeout')

		await runInWorker(script('parentPort.postMessage(1)'), null, 54_321)

		const timer = set.getCalls().find((call) => call.args[1] === 54_321)?.returnValue
		expect(timer).to.not.equal(undefined)
		expect(cleared.calledWith(timer)).to.equal(true)
	})

	it('ends a thread that takes longer than the limit', async () => {
		const err = await failure(runInWorker(script('for (;;) {}'), null, 100))

		expect(err.message).to.equal('The worker gave no result in 100 ms')
	})
})
