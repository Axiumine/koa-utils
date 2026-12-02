/**
 * Tests for private/lib/isDuplicateKeyError.mts
 *
 * One test shared by `throwIfMongoErr` (409) + email-change confirmation (answer `false`). Read defensively: `catch` hand over any value.
 * Branches: code on error itself, code on wrapped `parent`, other code, no code, not an object.
 */
import { isDuplicateKeyError } from '@private/lib/isDuplicateKeyError.mjs'
import { expect } from 'chai'

describe('private/lib/isDuplicateKeyError', () => {
	it('is true for errorResponse.code 11000', () => {
		expect(isDuplicateKeyError({ errorResponse: { code: 11000 }, message: 'E11000 duplicate key error' })).to.equal(true)
	})

	it('is true for parent.errorResponse.code 11000 (the error a wrapper put around the server error)', () => {
		expect(isDuplicateKeyError({ parent: { errorResponse: { code: 11000 } }, message: 'wrapped' })).to.equal(true)
	})

	it('is true when only the parent says 11000, whatever the error itself says', () => {
		expect(isDuplicateKeyError({ errorResponse: { code: 99 }, parent: { errorResponse: { code: 11000 } } })).to.equal(true)
	})

	it('is false for any other code, on the error and on the parent', () => {
		expect(isDuplicateKeyError({ errorResponse: { code: 99 } })).to.equal(false)
		expect(isDuplicateKeyError({ parent: { errorResponse: { code: 99 } } })).to.equal(false)
		expect(isDuplicateKeyError({ errorResponse: { code: 99 }, parent: { errorResponse: { code: 98 } } })).to.equal(false)
	})

	it('is false for the number 11000 as a string, or on the wrong key: only errorResponse.code counts', () => {
		expect(isDuplicateKeyError({ errorResponse: { code: '11000' } })).to.equal(false)
		expect(isDuplicateKeyError({ code: 11000 })).to.equal(false)
		expect(isDuplicateKeyError({ parent: { code: 11000 } })).to.equal(false)
	})

	// catch gets any value → must answer false, never raise a TypeError
	for (const [label, value] of [
		['undefined', undefined],
		['null', null],
		['a string', 'E11000'],
		['a number', 11000],
		['an empty object', {}],
		['a parent that is null', { parent: null }],
		['an errorResponse that is null', { errorResponse: null }]
	] as const) {
		it(`is false for ${label}, with no TypeError`, () => {
			expect(isDuplicateKeyError(value)).to.equal(false)
		})
	}
})
