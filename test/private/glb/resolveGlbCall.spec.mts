import { resolveGlbCall } from '@private/glb/resolveGlbCall.mjs'
import { expect } from 'chai'

import { GLB_POLICY_DEFAULTS } from '../../../dist/files/GLB_POLICY_DEFAULTS.mjs'

const MAX_TIMEOUT = 2_147_483_647

const bad = (options: object): Error => {
	try {
		resolveGlbCall(options)
	} catch (error) {
		return error as Error
	}
	return expect.fail('expected a throw')
}

describe('private/glb/resolveGlbCall', () => {
	it('no options → policy defaults, timeout 30000, maxWaiting 100', () => {
		expect(resolveGlbCall({})).to.deep.equal({ policy: GLB_POLICY_DEFAULTS, timeout: 30_000, maxWaiting: 100 })
	})

	it('timeout + maxWaiting given → kept, and not members of policy', () => {
		const call = resolveGlbCall({ timeout: 5, maxWaiting: 3 })
		expect(call.timeout).to.equal(5)
		expect(call.maxWaiting).to.equal(3)
		// policy go to worker, names of its limits = what refused file report → must not widen
		expect(call.policy).to.deep.equal(GLB_POLICY_DEFAULTS)
		expect(call.policy).to.not.have.any.keys('timeout', 'maxWaiting')
	})

	it('limits of the policy go to the policy', () => {
		const call = resolveGlbCall({ maxNodes: 7, timeout: 5 })
		expect(call.policy).to.deep.equal({ ...GLB_POLICY_DEFAULTS, maxNodes: 7 })
		expect(call.timeout).to.equal(5)
	})

	it('undefined → default, as for every other option', () => {
		const call = resolveGlbCall({ timeout: undefined, maxWaiting: undefined })
		expect([call.timeout, call.maxWaiting]).to.deep.equal([30_000, 100])
	})

	it('timeout: whole number 1 to 2147483647', () => {
		expect(resolveGlbCall({ timeout: 1 }).timeout).to.equal(1)
		expect(resolveGlbCall({ timeout: MAX_TIMEOUT }).timeout).to.equal(MAX_TIMEOUT)
		for (const timeout of [0, -1, 1.5, Number.NaN, MAX_TIMEOUT + 1, Number.POSITIVE_INFINITY, '5']) {
			const error = bad({ timeout })
			expect(error, String(timeout)).to.be.instanceOf(TypeError)
			expect(error.message).to.equal('Invalid sanitiseGlb.timeout: expected a whole number from 1 to 2147483647')
		}
	})

	it('maxWaiting: whole number from 1', () => {
		expect(resolveGlbCall({ maxWaiting: 1 }).maxWaiting).to.equal(1)
		expect(resolveGlbCall({ maxWaiting: Number.MAX_SAFE_INTEGER }).maxWaiting).to.equal(Number.MAX_SAFE_INTEGER)
		for (const maxWaiting of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, '5']) {
			const error = bad({ maxWaiting })
			expect(error, String(maxWaiting)).to.be.instanceOf(TypeError)
			expect(error.message).to.equal(`Invalid sanitiseGlb.maxWaiting: expected a whole number from 1 to ${Number.MAX_SAFE_INTEGER}`)
		}
	})

	it('a key that is neither a limit nor a call option is still refused by name', () => {
		const error = bad({ timout: 5 })
		expect(error).to.be.instanceOf(TypeError)
		expect(error.message).to.equal('sanitiseGlb: unknown option timout')
	})

	it('a bad limit of the policy is refused with the message of the policy', () => {
		expect(bad({ maxNodes: 0, timeout: 5 }).message).to.equal('sanitiseGlb: option maxNodes must be a positive integer')
	})
})
