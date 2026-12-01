import { assertImageLimits } from '@private/files/assertImageLimits.mjs'
import { expect } from 'chai'

const MAX = Number.MAX_SAFE_INTEGER

describe('assertImageLimits', () => {
	it('accepts no limit, one limit, both, and the extremes 1 and the largest safe integer', () => {
		expect(() => assertImageLimits({})).to.not.throw()
		expect(() => assertImageLimits({ maxPixels: 1 })).to.not.throw()
		expect(() => assertImageLimits({ maxWaiting: MAX })).to.not.throw()
		expect(() => assertImageLimits({ maxPixels: MAX, maxWaiting: 1 })).to.not.throw()
	})

	it('accepts an explicit undefined: same as not given', () => {
		expect(() => assertImageLimits({ maxPixels: undefined, maxWaiting: undefined })).to.not.throw()
	})

	// 0 = no limit for sharp, NaN = unset env var through Number → either switch the check off
	for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, MAX + 1, '5' as unknown as number]) {
		it(`SECURITY: rejects maxPixels ${String(value)} (${typeof value}) with a TypeError`, () => {
			expect(() => assertImageLimits({ maxPixels: value })).to.throw(
				TypeError,
				`Invalid maxPixels: expected a whole number from 1 to ${MAX}`
			)
		})

		it(`rejects maxWaiting ${String(value)} (${typeof value}) with a TypeError`, () => {
			expect(() => assertImageLimits({ maxWaiting: value })).to.throw(
				TypeError,
				`Invalid maxWaiting: expected a whole number from 1 to ${MAX}`
			)
		})
	}

	it('checks maxPixels before maxWaiting', () => {
		expect(() => assertImageLimits({ maxPixels: 0, maxWaiting: 0 })).to.throw(TypeError, 'Invalid maxPixels')
	})
})
