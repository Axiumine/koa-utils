import { assertKnownKeys } from '@private/lib/assertKnownKeys.mjs'
import { expect } from 'chai'

describe('private/lib/assertKnownKeys', () => {
	it('an empty object and known keys pass, an undefined value included', () => {
		expect(() => assertKnownKeys({}, ['a'], 'options')).to.not.throw()
		expect(() => assertKnownKeys({ a: 1, b: undefined }, ['a', 'b'], 'options')).to.not.throw()
	})

	it('names the first unknown key and the option', () => {
		expect(() => assertKnownKeys({ a: 1, x: 2, y: 3 }, ['a'], 'webp')).to.throw(TypeError, 'Unknown key in webp: x')
		expect(() => assertKnownKeys({ constructor: 1 }, [], 'options')).to.throw(TypeError, 'Unknown key in options: constructor')
	})

	for (const value of [null, undefined, 'a', 5, true]) {
		it(`${String(value)} is not an object → TypeError`, () => {
			expect(() => assertKnownKeys(value, ['a'], 'strip')).to.throw(TypeError, 'Invalid strip: expected an object')
		})
	}
})
