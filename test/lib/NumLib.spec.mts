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

		it('parses an explicit plus sign', () => {
			expect(NumLib.parseFloatFixed('+1,5')).to.equal(1.5)
			expect(NumLib.parseFloatFixed('+7')).to.equal(7)
		})

		it('parses leading zeros and a long decimal part', () => {
			expect(NumLib.parseFloatFixed('007')).to.equal(7)
			expect(NumLib.parseFloatFixed('0,000123')).to.equal(0.000123)
		})

		it('ignores blanks at either end, one or many', () => {
			expect(NumLib.parseFloatFixed(' 12 ')).to.equal(12)
			expect(NumLib.parseFloatFixed('  -3,5  ')).to.equal(-3.5)
			expect(NumLib.parseFloatFixed('\t7\n')).to.equal(7)
		})

		it('still reads a lone separator before three digits as a decimal', () => {
			// 1.234 → 1.234, not 1234. Nothing in text say thousands → doc warn, locale = consumer job
			expect(NumLib.parseFloatFixed('1.234')).to.equal(1.234)
			expect(NumLib.parseFloatFixed('1,234')).to.equal(1.234)
		})

		it('reads a number near the top of the double range', () => {
			expect(NumLib.parseFloatFixed('1' + '0'.repeat(308))).to.equal(1e308)
		})

		it('throws TypeError on a value that is not a string, as before 12.0.0', () => {
			// out of TS contract → JS caller only. `.replace` missing → TypeError, never NaN
			expect(() => NumLib.parseFloatFixed(null as unknown as string)).to.throw(TypeError)
			expect(() => NumLib.parseFloatFixed(3 as unknown as string)).to.throw(TypeError)
		})

		// Strict since 12.0.0 (docs/code/lib-utilities.md NumLib table): whole input = 1 number, else NaN. Change → update docs same commit.
		describe('input that is not one plain number gives NaN', () => {
			const cases: string[] = [
				// grouping: the 1000-fold error of 11.x
				'1.234,56',
				'1,234.56',
				'1 234,56',
				'1 234',
				'1’234,56',
				// 2nd separator
				'1,2,3',
				'1.2.3',
				'1,,5',
				'1.,5',
				'1,.5',
				// text around the number
				'12abc',
				'abc12',
				'1x5',
				'1;5',
				'50%',
				'3,5 kg',
				'12px',
				'1 2',
				'- 3',
				'+ 3',
				'--3',
				'+-3',
				// exponent, hex, words
				'1e3',
				'1,5e2',
				'1e400',
				'Infinity',
				'-Infinity',
				'NaN',
				'0x10',
				// missing digit on one side of the separator
				'.5',
				',5',
				'1.',
				'1,',
				'-.5',
				'.',
				',',
				'-',
				'+',
				// empty or blank only
				'',
				' ',
				// not ASCII digits, not the ASCII minus
				'٣',
				'−3',
				// line break inside
				'1\n2'
			]
			for (const input of cases) {
				it(`${JSON.stringify(input)} gives NaN`, () => {
					expect(Number.isNaN(NumLib.parseFloatFixed(input))).to.equal(true)
				})
			}
		})

		it('refuses a very long digit run that ends in text without a blow-up', () => {
			// linear pattern → 200k digits + junk answers at once. Quadratic regex would hit mocha timeout
			expect(Number.isNaN(NumLib.parseFloatFixed('1'.repeat(200_000) + 'x'))).to.equal(true)
			expect(Number.isNaN(NumLib.parseFloatFixed(' '.repeat(200_000) + 'x'))).to.equal(true)
			expect(Number.isNaN(NumLib.parseFloatFixed('1,' + '1'.repeat(200_000) + ',1'))).to.equal(true)
		})

		describe('a number beyond the range of a double', () => {
			it('gives NaN, not Infinity, for a long digit string', () => {
				expect(Number.isNaN(NumLib.parseFloatFixed('9'.repeat(400)))).to.equal(true)
				expect(Number.isNaN(NumLib.parseFloatFixed('-' + '9'.repeat(400)))).to.equal(true)
			})

			it('gives NaN for the same number written with a decimal part', () => {
				expect(Number.isNaN(NumLib.parseFloatFixed('9'.repeat(400) + ',5'))).to.equal(true)
			})
		})
	})
})
