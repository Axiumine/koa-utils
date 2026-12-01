// worker entry run in this thread w/ stand-in port + data. Inside real worker: no coverage, no mutant active →
// entry would stay unchecked by mutation gate. Real thread: test/files/sanitiseGlb.spec.mts
import { resolveGlbPolicy } from '@private/glb/resolveGlbPolicy.mjs'
import { expect } from 'chai'
import { randomUUID } from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import threads from 'node:worker_threads'

import { buildGlb } from '../../helpers/glbFixtures.mjs'

describe('sanitiseGlbWorker', () => {
	const real = { parentPort: threads.parentPort, workerData: threads.workerData }

	afterEach(() => {
		Object.assign(threads, real)
		syncBuiltinESMExports()
	})

	it('posts the result for the file and the policy of its data to the parent', async () => {
		const posted: { value: { accepted: boolean; stats: { inputBytes: number } }; transferList: ArrayBuffer[] }[] = []
		const bytes = await buildGlb({ triangles: 5 })
		Object.assign(threads, {
			parentPort: {
				postMessage: (value: never, transferList: ArrayBuffer[]) => posted.push({ value, transferList })
			},
			workerData: { bytes, policy: resolveGlbPolicy({}) }
		})
		syncBuiltinESMExports()

		// new URL per run: cached module would not run again when Stryker repeat the test in 1 process
		await import(new URL(`../../../dist/private/glb/sanitiseGlbWorker.mjs?${randomUUID()}`, import.meta.url).href)

		expect(posted).to.have.length(1)
		expect(posted[0]?.value.accepted).to.equal(true)
		expect(posted[0]?.value.stats.inputBytes).to.equal(bytes.length)
		expect(posted[0]?.transferList).to.have.length(1)
	})
})
