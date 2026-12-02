// Thread start, limits, mapping of limit errors. Real thread for what it prove, FakeWorker for the rest
import { resolveGlbPolicy } from '@private/glb/resolveGlbPolicy.mjs'
import { isStackOverflow, runSanitiseGlb } from '@private/glb/runSanitiseGlb.mjs'
import { expect } from 'chai'
import { syncBuiltinESMExports } from 'node:module'
import threads from 'node:worker_threads'
import sinon from 'sinon'

import type { IGlbSanitiseResult } from '../../../dist/files/IGlbSanitiseResult.mjs'
import { fakeWorkers } from '../../helpers/fakeWorker.mjs'
import { buildGlb } from '../../helpers/glbFixtures.mjs'
import { sanitiseGlb as inThisThread } from '../../helpers/sanitiseInProcess.mjs'

const LIMIT = 30_000
const policy = resolveGlbPolicy({})

const failure = async (run: Promise<unknown>): Promise<Error> => {
	try {
		await run
	} catch (e) {
		return e as Error
	}
	return expect.fail('expected a rejection')
}

describe('private/glb/runSanitiseGlb', function () {
	this.timeout(60_000)

	afterEach(() => {
		sinon.restore()
		syncBuiltinESMExports()
	})

	describe('in a real thread', () => {
		it('gives the result of the stages: same bytes, same stats as in this thread', async () => {
			const input = await buildGlb({ triangles: 20, extras: true, textures: [{ format: 'png' }] })

			const viaThread = await runSanitiseGlb(new Uint8Array(input), policy, LIMIT)
			const here = await inThisThread(input)

			expect(viaThread.accepted).to.equal(true)
			expect(here.accepted).to.equal(true)
			if (!viaThread.accepted || !here.accepted) return
			expect(viaThread.glb).to.be.instanceOf(Uint8Array)
			expect(Buffer.from(viaThread.glb).equals(Buffer.from(here.glb))).to.equal(true)
			expect(viaThread.stats).to.deep.equal(here.stats)
		})

		it('a hostile file gives the rejected result of the stages, not a throw', async () => {
			const result = await runSanitiseGlb(new Uint8Array(40), policy, LIMIT)

			expect(result.accepted).to.equal(false)
			expect(result.reasons.map((reason) => reason.code)).to.deep.equal(['GLB_BAD_MAGIC'])
			expect(result.stats.inputBytes).to.equal(40)
		})

		it('starts the thread on its own script, with 256 MB of heap, and hands it the file and the policy', async () => {
			const start = sinon.spy(threads, 'Worker')
			syncBuiltinESMExports()
			const bytes = await buildGlb()

			await runSanitiseGlb(new Uint8Array(bytes), policy, LIMIT)

			expect(start.callCount).to.equal(1)
			const [script, options] = start.firstCall.args as [URL, { workerData: { bytes: Uint8Array; policy: unknown }; resourceLimits: unknown }]
			expect(script.pathname).to.match(/\/dist\/private\/glb\/sanitiseGlbWorker\.mjs$/)
			expect(options.resourceLimits).to.deep.equal({ maxOldGenerationSizeMb: 256 })
			expect(options.workerData.policy).to.deep.equal(policy)
			expect(Buffer.from(options.workerData.bytes).equals(Buffer.from(bytes))).to.equal(true)
		})

		// 1 ms → thread boot alone (tens of ms) cannot make it → deadline always hit, no flake
		it('a thread that is still busy at the timeout gives TIMEOUT, with the input size and nothing else measured', async () => {
			const bytes = await buildGlb({ triangles: 5 })

			const result = await runSanitiseGlb(new Uint8Array(bytes), policy, 1)

			expect(result.accepted).to.equal(false)
			expect(result.reasons).to.deep.equal([{ code: 'TIMEOUT', message: 'the work on the file took longer than the timeout of 1 ms' }])
			expect(result.stats).to.deep.equal({
				inputBytes: bytes.length,
				outputBytes: 0,
				nodes: 0,
				meshes: 0,
				materials: 0,
				textures: 0,
				animations: 0,
				accessors: 0,
				triangles: 0,
				vertices: 0,
				bufferBytes: 0,
				maxTextureSide: 0,
				texturesReencoded: 0
			})
		})
	})

	describe('what the thread ends with', () => {
		const run = (bytes = new Uint8Array(100)): Promise<IGlbSanitiseResult> => runSanitiseGlb(bytes, policy, 500)

		it('out of memory gives OUT_OF_MEMORY: a file, not a bug', async () => {
			const { workers, started } = fakeWorkers()
			const pending = run(new Uint8Array(123))
			await started(1)

			workers[0]?.fail(Object.assign(new Error('heap'), { code: 'ERR_WORKER_OUT_OF_MEMORY' }))

			const result = await pending
			expect(result.accepted).to.equal(false)
			expect(result.reasons).to.deep.equal([
				{ code: 'OUT_OF_MEMORY', message: 'the file needs more memory than the worker thread may take' }
			])
			expect(result.stats.inputBytes).to.equal(123)
		})

		// validator (Dart) overflow stack on ~40 000-level chain → Error('Stack Overflow') + dartException, outside any try
		const overflow = (): Error => Object.assign(new Error('Stack Overflow'), { dartException: new RangeError('Maximum call stack size exceeded') })

		it('the stack overflow of the validator gives VALIDATOR_FAILED: a refusal of the file, not a throw', async () => {
			const { workers, started } = fakeWorkers()
			const pending = run(new Uint8Array(321))
			await started(1)

			workers[0]?.fail(overflow())

			const result = await pending
			expect(result.accepted).to.equal(false)
			expect(result.reasons).to.deep.equal([{ code: 'VALIDATOR_FAILED', message: 'the glTF Validator ran out of stack on the file' }])
			expect(result.stats.inputBytes).to.equal(321)
		})

		it('SECURITY: the match is narrow, any other error of the thread is thrown: Stack Overflow with no dartException, or another message', async () => {
			const lookalikes = [
				new Error('Stack Overflow'),
				Object.assign(new Error('Maximum call stack size exceeded'), { dartException: new RangeError('x') }),
				Object.assign(new Error('stack overflow'), { dartException: new RangeError('x') }),
				Object.assign(new Error('Stack Overflow: more'), { dartException: new RangeError('x') })
			]
			for (const bug of lookalikes) {
				const { workers, started } = fakeWorkers()
				const pending = run()
				await started(1)

				workers[0]?.fail(bug)

				expect(await failure(pending), bug.message).to.equal(bug)
				sinon.restore()
				syncBuiltinESMExports()
			}
		})

		it('isStackOverflow: true only for an Error with the message Stack Overflow and a dartException', () => {
			expect(isStackOverflow(overflow())).to.equal(true)
			expect(isStackOverflow(Object.assign(new RangeError('Stack Overflow'), { dartException: 0 }))).to.equal(true)
			expect(isStackOverflow(new Error('Stack Overflow'))).to.equal(false)
			expect(isStackOverflow(Object.assign(new Error('boom'), { dartException: 1 }))).to.equal(false)
			// not an Error: same fields, plain object, string, null, undefined
			expect(isStackOverflow({ message: 'Stack Overflow', dartException: 1 })).to.equal(false)
			for (const value of ['Stack Overflow', null, undefined, 0]) {
				expect(isStackOverflow(value)).to.equal(false)
			}
		})

		it('an error of the thread that is no limit is thrown as it is: nobody judged the file', async () => {
			const { workers, started } = fakeWorkers()
			const pending = run()
			await started(1)
			const bug = new Error('broken')

			workers[0]?.fail(bug)

			expect(await failure(pending)).to.equal(bug)
		})

		it('a thread that ends without a result is thrown too, with its exit code', async () => {
			const { workers, started } = fakeWorkers()
			const pending = run()
			await started(1)

			workers[0]?.quit(3)

			expect((await failure(pending)).message).to.equal('The worker stopped without a result (exit code 3)')
		})

		it('the result of the thread is passed on untouched', async () => {
			const { workers, started } = fakeWorkers()
			const pending = run()
			await started(1)
			const answer = { accepted: false, reasons: [{ code: 'JSON_INVALID', message: 'x' }], stats: { inputBytes: 1 } }

			workers[0]?.answer(answer)

			expect(await pending).to.equal(answer)
		})
	})
})
