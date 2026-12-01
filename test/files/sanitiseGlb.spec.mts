// Public fn, real thread or FakeWorker. Stages themselves: sanitiseGlb{Valid,Hostile,Depth,Integers,Views}.spec.mts,
// in this thread, via test/helpers/sanitiseInProcess.mts
import { expect } from 'chai'
import { syncBuiltinESMExports } from 'node:module'
import { availableParallelism } from 'node:os'
import threads from 'node:worker_threads'
import sinon from 'sinon'

import { sanitiseGlb } from '../../dist/files/sanitiseGlb.mjs'
import { type FakeWorker, fakeWorkers, type IFakeWorkers } from '../helpers/fakeWorker.mjs'
import { buildGlb, nodeChainGlb, packGlb } from '../helpers/glbFixtures.mjs'
import { sanitiseGlb as inThisThread } from '../helpers/sanitiseInProcess.mjs'

const PLACES = Math.min(4, availableParallelism())
const BUSY = 'Too many GLB files are waiting to be sanitised'
// whatever a thread posts, here: a refusal. Fake threads do not run the stages
const REFUSED = { accepted: false, reasons: [{ code: 'GLB_BAD_MAGIC', message: 'fake' }], stats: { inputBytes: 0 } }

const failure = async (run: Promise<unknown>): Promise<Error> => {
	try {
		await run
	} catch (e) {
		return e as Error
	}
	return expect.fail('expected a rejection')
}

// answer every fake thread, also those that start when a place frees, until all calls are settled
async function drain(calls: Promise<unknown>[], workers: FakeWorker[]): Promise<void> {
	let finished = false
	void Promise.allSettled(calls).then(() => {
		finished = true
	})
	let answered = 0
	while (!finished) {
		while (answered < workers.length) workers[answered++]?.answer(REFUSED)
		await new Promise((resolve) => setImmediate(resolve))
	}
}

describe('files/sanitiseGlb', function () {
	this.timeout(60_000)
	let fake: IFakeWorkers | undefined
	const calls: Promise<unknown>[] = []

	// a call that stays pending would keep a place of the line for every later spec
	afterEach(async () => {
		if (fake) await drain(calls, fake.workers)
		calls.length = 0
		fake = undefined
		sinon.restore()
		syncBuiltinESMExports()
	})

	const track = <T,>(call: Promise<T>): Promise<T> => {
		calls.push(call.catch(() => undefined))
		return call
	}

	describe('in a worker thread', () => {
		it('gives the result of the stages: the same bytes and stats as in this thread', async () => {
			const input = await buildGlb({ triangles: 20, extras: true, textures: [{ format: 'png' }, { format: 'jpeg' }] })

			const result = await sanitiseGlb(input)
			const here = await inThisThread(input)

			expect(result.accepted).to.equal(true)
			if (!result.accepted || !here.accepted) return expect.fail('rejected')
			expect(result.glb).to.be.instanceOf(Uint8Array)
			expect(Buffer.from(result.glb).equals(Buffer.from(here.glb))).to.equal(true)
			expect(result.stats).to.deep.equal(here.stats)
			expect(result.reasons).to.deep.equal([])
		})

		it('starts one thread per call, limited to 256 MB of heap', async () => {
			const start = sinon.spy(threads, 'Worker')
			syncBuiltinESMExports()
			const input = await buildGlb()

			await sanitiseGlb(input)
			await sanitiseGlb(input)

			expect(start.callCount).to.equal(2)
			expect((start.firstCall.args[1] as { resourceLimits: unknown }).resourceLimits).to.deep.equal({ maxOldGenerationSizeMb: 256 })
		})

		it('a hostile file is refused as a result, never thrown', async () => {
			const result = await sanitiseGlb(new Uint8Array(40))

			expect(result.accepted).to.equal(false)
			expect(result.reasons.map((reason) => reason.code)).to.deep.equal(['GLB_BAD_MAGIC'])
		})

		// no real OOM here, FakeWorker only. Heap limit of thread NOT a guarantee on Node 24: shape no cap stop → V8 fatal OOM,
		// exit 134, whole suite dead. Capped shapes below run for real: cap refuse before parse, heap never touched
		it('a thread that needs more heap than it may take gives OUT_OF_MEMORY: a refusal of the file, not a throw', async () => {
			fake = fakeWorkers()
			const input = await buildGlb()
			const pending = track(sanitiseGlb(input))
			await fake.started(1)

			fake.workers[0]?.fail(Object.assign(new Error('heap'), { code: 'ERR_WORKER_OUT_OF_MEMORY' }))

			const result = await pending
			expect(result.accepted).to.equal(false)
			expect(result.reasons.map((reason) => reason.code)).to.deep.equal(['OUT_OF_MEMORY'])
			expect(result.stats.inputBytes).to.equal(input.length)
		})

		// real thread, real shapes that ended whole process on Node 24 (24.14.0, 24.22.1) before the 2 caps. Now refused from text
		it('SECURITY: 1 390 000 empty samplers (4 MiB of JSON) are refused as LIMIT_EXCEEDED maxJsonObjects, the process lives', async () => {
			const json = `{"asset":{"version":"2.0"},"samplers":[${'{},'.repeat(1_389_999)}{}]}`

			const result = await sanitiseGlb(packGlb(json))

			expect(result.accepted).to.equal(false)
			expect(result.reasons.map((reason) => [reason.code, reason.limit])).to.deep.equal([['LIMIT_EXCEEDED', 'maxJsonObjects']])
		})

		it('SECURITY: 500 and 3000 scenes over one root of 10 000 nodes are refused as LIMIT_EXCEEDED maxScenes, the process lives', async () => {
			const nodes = [{ children: Array.from({ length: 9999 }, (_, index) => index + 1) }, ...Array.from({ length: 9999 }, () => ({}))]
			for (const scenes of [500, 3000]) {
				const json = { asset: { version: '2.0' }, scene: 0, scenes: Array.from({ length: scenes }, () => ({ nodes: [0] })), nodes }

				const result = await sanitiseGlb(packGlb(json))

				expect(result.accepted, String(scenes)).to.equal(false)
				expect(result.reasons.map((reason) => reason.limit), String(scenes)).to.deep.equal(['maxScenes'])
			}
		})

		// 40 000-level chain, depth + node caps raised → validator (Dart) overflow its stack in the thread. Error('Stack Overflow')
		// + dartException reach runSanitiseGlb → refusal. Hostile file never throws
		it('a node chain of 40 000 levels, with maxNodeDepth and maxNodes raised, is refused as VALIDATOR_FAILED, not thrown', async () => {
			const result = await sanitiseGlb(nodeChainGlb(40_000), { maxNodeDepth: 100_000, maxNodes: 100_000 })

			expect(result.accepted).to.equal(false)
			expect(result.reasons.map((reason) => reason.code)).to.deep.equal(['VALIDATOR_FAILED'])
			expect(result.stats.inputBytes).to.be.greaterThan(0)
		})

		it('a thread that is still busy at the timeout gives TIMEOUT', async () => {
			const result = await sanitiseGlb(await buildGlb(), { timeout: 1 })

			expect(result.accepted).to.equal(false)
			expect(result.reasons.map((reason) => reason.code)).to.deep.equal(['TIMEOUT'])
		})

		it('an error of the thread that is no limit is thrown, not turned into a result', async () => {
			fake = fakeWorkers()
			const pending = track(sanitiseGlb(await buildGlb()))
			await fake.started(1)
			const bug = new Error('broken')

			fake.workers[0]?.fail(bug)

			expect(await failure(pending)).to.equal(bug)
		})
	})

	describe('the copy of the input', () => {
		it('does not change the input', async () => {
			const input = await buildGlb({ extras: true, textures: [{ format: 'png' }] })
			const copy = new Uint8Array(input)

			await sanitiseGlb(input)

			expect(Buffer.from(input).equals(Buffer.from(copy))).to.equal(true)
		})

		it('takes a Buffer, and a view into a bigger buffer (offset and length of the view are honoured)', async () => {
			const input = await buildGlb({ triangles: 5 })
			expect((await sanitiseGlb(Buffer.from(input))).accepted).to.equal(true)
			const padded = new Uint8Array(input.length + 100)
			padded.set(input, 50)
			expect((await sanitiseGlb(padded.subarray(50, 50 + input.length))).accepted).to.equal(true)
		})

		it('works on a private copy: the caller may change its array right after the call', async () => {
			const input = await buildGlb({ triangles: 5, extras: true })
			const copy = new Uint8Array(input)
			const pending = sanitiseGlb(input)
			input.fill(0)

			const result = await pending

			expect(result.accepted).to.equal(true)
			expect(result.stats.inputBytes).to.equal(copy.length)
			const again = await sanitiseGlb(copy)
			expect(again.accepted && result.accepted && Buffer.from(result.glb).equals(Buffer.from(again.glb))).to.equal(true)
		})

		// copy made at call, before line → bytes in a waiting call do not change under it. Exact size: structured clone of a view send its
		// whole buffer, caller may hold 1 GiB of which this file is a slice
		it('hands the thread a copy of its own, as long as the file and alone on its buffer', async () => {
			fake = fakeWorkers()
			const input = await buildGlb({ triangles: 5 })
			const padded = new Uint8Array(input.length + 100)
			padded.set(input, 50)
			const view = padded.subarray(50, 50 + input.length)
			const pending = track(sanitiseGlb(view))
			view.fill(7)
			await fake.started(1)

			const sent = (fake.workers[0]?.options.workerData as { bytes: Uint8Array }).bytes

			expect(Buffer.from(sent).equals(Buffer.from(input))).to.equal(true)
			expect(sent.byteOffset).to.equal(0)
			expect(sent.buffer.byteLength).to.equal(input.length)
			expect(sent.buffer).to.not.equal(padded.buffer)
			fake.workers[0]?.answer(REFUSED)
			await pending
		})
	})

	describe('misuse throws, a hostile file does not', () => {
		it('input that is not a Uint8Array is a TypeError', async () => {
			for (const input of ['glTF', 5, null, undefined, {}, [1, 2, 3], new ArrayBuffer(40)]) {
				const caught = await failure(sanitiseGlb(input as unknown as Uint8Array))

				expect(caught, String(input)).to.be.instanceOf(TypeError)
				expect(caught.message).to.equal('sanitiseGlb: input must be a Uint8Array or a Buffer')
			}
		})

		it('an invalid option is a TypeError, and a name the sanitiser cannot rewrite a RangeError', async () => {
			const input = await buildGlb()
			const run = (options: object) => failure(sanitiseGlb(input, options))

			expect(await run({ maxNodes: 0 })).to.be.instanceOf(TypeError)
			expect(await run({ nope: 1 })).to.be.instanceOf(TypeError)
			expect(await run({ allowedExtensions: ['KHR_draco_mesh_compression'] })).to.be.instanceOf(RangeError)
		})

		it('timeout and maxWaiting must be whole numbers, and no thread is started for a bad call', async () => {
			const start = sinon.spy(threads, 'Worker')
			syncBuiltinESMExports()
			const input = await buildGlb()

			for (const options of [{ timeout: 0 }, { timeout: 1.5 }, { maxWaiting: 0 }, { maxWaiting: Number.NaN }]) {
				expect(await failure(sanitiseGlb(input, options)), JSON.stringify(options)).to.be.instanceOf(TypeError)
			}
			expect(start.called).to.equal(false)
		})

		it('options are checked before the input, so a bad option fails on any file', async () => {
			const caught = await failure(sanitiseGlb(new Uint8Array(), { maxNodes: -1 }))

			expect(caught).to.be.instanceOf(TypeError)
			expect(caught.message).to.equal('sanitiseGlb: option maxNodes must be a positive integer')
		})
	})

	describe('timeout', () => {
		// timer started with the thread, so a call that waits for its turn is not counted
		it('30 000 ms by default, and the one the caller gives', async () => {
			fake = fakeWorkers()
			const set = sinon.spy(globalThis, 'setTimeout')
			const input = await buildGlb()

			const first = track(sanitiseGlb(input))
			const second = track(sanitiseGlb(input, { timeout: 54_321 }))
			await fake.started(2)

			const delays = set.getCalls().map((call) => call.args[1])
			expect(delays).to.include(30_000)
			expect(delays).to.include(54_321)
			fake.workers.forEach((worker) => worker.answer(REFUSED))
			await Promise.all([first, second])
		})
	})

	describe('the line', () => {
		it(`${PLACES} calls run at once, the next ones wait, and a call that finds maxWaiting calls waiting throws the busy error at once`, async () => {
			fake = fakeWorkers()
			const input = await buildGlb()
			const running = Array.from({ length: PLACES }, () => track(sanitiseGlb(input)))
			await fake.started(PLACES)
			const waiting = [track(sanitiseGlb(input, { maxWaiting: 2 })), track(sanitiseGlb(input, { maxWaiting: 2 }))]

			const refused = track(sanitiseGlb(input, { maxWaiting: 2 }))
			const error = await failure(refused)

			expect(error).to.be.instanceOf(Error)
			expect(error.message).to.equal(BUSY)
			// no thread for the ones that wait or were refused: the file was not looked at
			expect(fake.workers).to.have.length(PLACES)
			// same line, one more place for waiting: that call waits instead of throwing
			const patient = track(sanitiseGlb(input, { maxWaiting: 3 }))
			fake.workers.forEach((worker) => worker.answer(REFUSED))
			await drain([...running, ...waiting, patient], fake.workers)
			expect((await patient).accepted).to.equal(false)
		})

		it('the default line holds 100 waiting calls', async () => {
			fake = fakeWorkers()
			const input = await buildGlb()
			const all = Array.from({ length: PLACES + 100 }, () => track(sanitiseGlb(input)))
			await fake.started(PLACES)

			const error = await failure(track(sanitiseGlb(input)))

			expect(error.message).to.equal(BUSY)
			await drain(all, fake.workers)
		})
	})
})
