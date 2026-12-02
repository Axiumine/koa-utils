import { throwIfMongoErr } from '@lib/MongoDB/throwIfMongoErr.mjs'
import { expect } from 'chai'

import { expectGraphQLError } from '../../helpers/assertGraphQLError.mjs'

describe('throwIfMongoErr', () => {
	it('throws 409 Conflict for direct DuplicateKeyError (code 11000)', () => {
		expectGraphQLError(
			() => throwIfMongoErr({ errorResponse: { code: 11000 }, message: 'dup' } as never),
			409,
			'Conflict',
			'You have already done this.'
		)
	})

	it('throws 409 Conflict for nested parent.errorResponse.code = 11000', () => {
		expectGraphQLError(
			() => throwIfMongoErr({ parent: { errorResponse: { code: 11000 } }, message: 'dup' } as never),
			409,
			'Conflict',
			'You have already done this.'
		)
	})

	it('throws 400 Bad Request when message starts with [Validator]', () => {
		expectGraphQLError(
			() => throwIfMongoErr({ message: '[Validator] field bad' } as never),
			400,
			'Bad Request',
			'field bad'
		)
	})

	it('does nothing for unknown error', () => {
		expect(() => throwIfMongoErr({ message: 'random' } as never)).to.not.throw()
	})

	it('does nothing when errorResponse.code is not 11000', () => {
		expect(() =>
			throwIfMongoErr({ errorResponse: { code: 99 }, message: 'x' } as never)
		).to.not.throw()
	})
})

describe('throwIfMongoErr — mutation guards', () => {
	it('does nothing when only the nested parent.errorResponse.code differs from 11000', () => {
		// parent + errorResponse present but code not DuplicateKey → 3rd operand of the `||` must stay a real compare
		expect(() =>
			throwIfMongoErr({ parent: { errorResponse: { code: 99 } }, message: 'x' } as never)
		).to.not.throw()
	})
})

describe('throwIfMongoErr — SECURITY: input that is not a Mongo error', () => {
	// catch gets any value → must return, not raise TypeError (caller then reports + answers 500)
	const values: [string, unknown][] = [
		['undefined', undefined],
		['null', null],
		['a string', 'boom'],
		['a number', 5],
		['an empty object', {}],
		['an object with a non-string message', { message: 42 }],
		['an object with errorResponse null', { errorResponse: null, message: 'x' }],
		['an object with parent null', { parent: null, message: 'x' }],
		['an object with parent but no errorResponse', { parent: {}, message: 'x' }]
	]
	for (const [label, value] of values) {
		it(`returns normally for ${label}`, () => {
			expect(throwIfMongoErr(value)).to.equal(undefined)
		})
	}

	it('a bare string with the [Validator] prefix is not a Validator error (no message field)', () => {
		expect(() => throwIfMongoErr('[Validator] bad')).to.not.throw()
	})

	it('still maps duplicate key when the error has no message at all', () => {
		expectGraphQLError(() => throwIfMongoErr({ errorResponse: { code: 11000 } }), 409, 'Conflict')
		expectGraphQLError(() => throwIfMongoErr({ parent: { errorResponse: { code: 11000 } } }), 409, 'Conflict')
	})

	it('maps [Validator] from an Error instance', () => {
		expectGraphQLError(() => throwIfMongoErr(new Error('[Validator] Path name is required')), 400, 'Bad Request', 'Path name is required')
	})
})
