import { hasNonFiniteNumber } from '@private/glb/hasNonFiniteNumber.mjs'
import { expect } from 'chai'

describe('private/glb/hasNonFiniteNumber', () => {
	it('finite numbers and every other JSON value kind → false', () => {
		const value = {
			a: 0,
			b: -0,
			c: 1.5,
			d: Number.MAX_VALUE,
			e: -Number.MAX_VALUE,
			f: 'x',
			g: '1e400',
			h: true,
			i: false,
			j: null,
			k: [],
			l: {},
			m: [1, [2, { n: [3] }]]
		}
		expect(hasNonFiniteNumber(value)).to.equal(false)
	})

	it('bare values at the root', () => {
		for (const value of [0, 'a', 'ab', true, null, undefined, [], {}]) {
			expect(hasNonFiniteNumber(value), String(value)).to.equal(false)
		}
		for (const value of [Infinity, -Infinity, NaN]) {
			expect(hasNonFiniteNumber(value), String(value)).to.equal(true)
		}
	})

	it('Infinity, -Infinity and NaN in an object, an array and a mix of both → true', () => {
		for (const bad of [Infinity, -Infinity, NaN]) {
			expect(hasNonFiniteNumber({ a: bad }), `object ${bad}`).to.equal(true)
			expect(hasNonFiniteNumber([bad]), `array ${bad}`).to.equal(true)
			expect(hasNonFiniteNumber({ a: [1, { b: [{ c: bad }] }] }), `mix ${bad}`).to.equal(true)
		}
	})

	it('found beside finite siblings, first, middle and last', () => {
		expect(hasNonFiniteNumber([Infinity, 1, 2])).to.equal(true)
		expect(hasNonFiniteNumber([1, Infinity, 2])).to.equal(true)
		expect(hasNonFiniteNumber([1, 2, Infinity])).to.equal(true)
		expect(hasNonFiniteNumber({ a: 1, b: [2], c: { d: Infinity }, e: 3 })).to.equal(true)
	})

	it('a key named __proto__ of its own is walked like any other', () => {
		expect(hasNonFiniteNumber(JSON.parse('{"__proto__":{"a":2e999}}'))).to.equal(true)
		expect(hasNonFiniteNumber(JSON.parse('{"__proto__":{"a":2}}'))).to.equal(false)
	})

	it('no recursion and no spread: 3 million elements in one array, a million levels in a chain', () => {
		const wide = new Array<number>(3_000_000).fill(0)
		expect(hasNonFiniteNumber(wide)).to.equal(false)
		wide[2_999_999] = Infinity
		expect(hasNonFiniteNumber(wide)).to.equal(true)
		let chain: unknown[] = [Infinity]
		for (let level = 0; level < 1_000_000; level++) chain = [chain]
		expect(hasNonFiniteNumber(chain)).to.equal(true)
	})
})
