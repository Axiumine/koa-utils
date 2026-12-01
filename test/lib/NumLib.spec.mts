import { expect } from 'chai'

import { NumLib } from '@lib/NumLib.mjs'

describe('NumLib', () => {
	it('can be instantiated with new', () => {
		const instance = new NumLib()
		expect(instance).to.be.instanceOf(NumLib)
	})

	describe('parseFloatFixed', () => {
		it('parses dot-separated decimals', () => {
			expect(NumLib.parseFloatFixed('1.5')).to.equal(1.5)
		})

		it('replaces commas with dots before parsing', () => {
			expect(NumLib.parseFloatFixed('1,5')).to.equal(1.5)
		})

		it('returns NaN on garbage input', () => {
			expect(Number.isNaN(NumLib.parseFloatFixed('abc'))).to.equal(true)
		})

		it('parses negative values', () => {
			expect(NumLib.parseFloatFixed('-3,14')).to.equal(-3.14)
		})

		it('parses integer-looking strings', () => {
			expect(NumLib.parseFloatFixed('42')).to.equal(42)
		})

		// Doc pin (docs/code/lib-utilities.md NumLib table): no format check → wrong number, even Infinity, not NaN. Change → update docs same commit.
		describe('input that is not a plain number (documented, not validated)', () => {
			const cases: [string, number][] = [
				['1.234,56', 1.234],
				['1,234.56', 1.234],
				['1,2,3', 1.2],
				['12abc', 12],
				['1e3', 1000],
				['1,5e2', 150],
				['1e400', Infinity],
				['Infinity', Infinity],
				['-Infinity', -Infinity],
				['0x10', 0]
			]
			for (const [input, expected] of cases) {
				it(`'${input}' gives ${expected}, not NaN and not what the user meant`, () => {
					expect(NumLib.parseFloatFixed(input)).to.equal(expected)
				})
			}
		})
	})
})
