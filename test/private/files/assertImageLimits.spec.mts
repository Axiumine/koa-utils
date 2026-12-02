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

	describe('timeout', () => {
		// sharp: whole seconds 0..3600, throws else. 0 = no limit → 1 ms is lowest, 3 600 000 ms highest
		it('accepts 1, 3 600 000 and nothing', () => {
			expect(() => assertImageLimits({ timeout: 1 })).to.not.throw()
			expect(() => assertImageLimits({ timeout: 3_600_000 })).to.not.throw()
			expect(() => assertImageLimits({ timeout: undefined })).to.not.throw()
		})

		for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 3_600_001, '5' as unknown as number]) {
			it(`SECURITY: rejects timeout ${String(value)} (${typeof value}) with a TypeError`, () => {
				expect(() => assertImageLimits({ timeout: value })).to.throw(
					TypeError,
					'Invalid timeout: expected a whole number from 1 to 3600000'
				)
			})
		}
	})

	describe('maxOutputBytes', () => {
		it('accepts 1, the largest safe integer and nothing', () => {
			expect(() => assertImageLimits({ maxOutputBytes: 1 })).to.not.throw()
			expect(() => assertImageLimits({ maxOutputBytes: MAX })).to.not.throw()
			expect(() => assertImageLimits({ maxOutputBytes: undefined })).to.not.throw()
		})

		// 0 would refuse every image, NaN (unset env var through Number) make `size > NaN` false → cap off
		for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, MAX + 1, '5' as unknown as number]) {
			it(`SECURITY: rejects maxOutputBytes ${String(value)} (${typeof value}) with a TypeError`, () => {
				expect(() => assertImageLimits({ maxOutputBytes: value })).to.throw(
					TypeError,
					`Invalid maxOutputBytes: expected a whole number from 1 to ${MAX}`
				)
			})
		}
	})

	it('checks the limits in order: maxPixels, maxWaiting, timeout, maxOutputBytes', () => {
		expect(() => assertImageLimits({ maxWaiting: 0, timeout: 0, maxOutputBytes: 0 })).to.throw(TypeError, 'Invalid maxWaiting')
		expect(() => assertImageLimits({ timeout: 0, maxOutputBytes: 0 })).to.throw(TypeError, 'Invalid timeout')
		expect(() => assertImageLimits({ maxOutputBytes: 0 })).to.throw(TypeError, 'Invalid maxOutputBytes')
	})
})
