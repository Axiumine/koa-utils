// logic of worker entry, run in THIS thread w/ stand-in port. Entry itself: sanitiseGlbWorker.spec.mts
import { postSanitised } from '@private/glb/postSanitised.mjs'
import { resolveGlbPolicy } from '@private/glb/resolveGlbPolicy.mjs'
import { expect } from 'chai'

import { buildGlb } from '../../helpers/glbFixtures.mjs'

interface IPosted {
	value: { accepted: boolean; glb?: Uint8Array; reasons: { code: string }[] }
	transferList: ArrayBuffer[]
}

const portOf = (posted: IPosted[]) => ({
	postMessage: (value: unknown, transferList: ArrayBuffer[]) => posted.push({ value: value as IPosted['value'], transferList })
})

describe('private/glb/postSanitised', () => {
	it('accepted file: posts the result once, and the bytes of the new file move instead of being copied', async () => {
		const posted: IPosted[] = []
		const bytes = await buildGlb({ triangles: 5, extras: true })

		await postSanitised(portOf(posted), { bytes, policy: resolveGlbPolicy({}) })

		expect(posted).to.have.length(1)
		const { value, transferList } = posted[0] as IPosted
		expect(value.accepted).to.equal(true)
		// same buffer object, not a copy → parent get it without copy
		expect(transferList).to.have.length(1)
		expect(transferList[0]).to.equal((value.glb as Uint8Array).buffer)
	})

	it('rejected file: posts the result once, nothing to move', async () => {
		const posted: IPosted[] = []

		await postSanitised(portOf(posted), { bytes: new Uint8Array(40), policy: resolveGlbPolicy({}) })

		expect(posted).to.have.length(1)
		const { value, transferList } = posted[0] as IPosted
		expect(value.accepted).to.equal(false)
		expect(value.reasons.map((reason) => reason.code)).to.deep.equal(['GLB_BAD_MAGIC'])
		expect(transferList).to.deep.equal([])
	})

	it('runs the stages with the policy it was given', async () => {
		const posted: IPosted[] = []
		const bytes = await buildGlb({ triangles: 5 })

		await postSanitised(portOf(posted), { bytes, policy: resolveGlbPolicy({ maxOutputBytes: 10 }) })

		const { value } = posted[0] as IPosted
		expect(value.reasons.map((reason) => reason.code)).to.deep.equal(['LIMIT_EXCEEDED'])
	})
})
