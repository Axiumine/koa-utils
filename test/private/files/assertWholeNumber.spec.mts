import { assertWholeNumber } from '@private/files/assertWholeNumber.mjs'
import { expect } from 'chai'

describe('assertWholeNumber', () => {
	it('accepts 1, the maximum, and the largest safe integer by default', () => {
		expect(() => assertWholeNumber(1, 'n', 100)).to.not.throw()
		expect(() => assertWholeNumber(100, 'n', 100)).to.not.throw()
		expect(() => assertWholeNumber(Number.MAX_SAFE_INTEGER, 'n')).to.not.throw()
	})

	// cast: JS caller may pass a non-number
	for (const value of [0, -1, 101, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '5' as unknown as number]) {
		it(`rejects ${String(value)} (${typeof value}) with a TypeError naming the option and the range`, () => {
			expect(() => assertWholeNumber(value, 'maxThing', 100)).to.throw(
				TypeError,
				'Invalid maxThing: expected a whole number from 1 to 100'
			)
		})
	}
})
