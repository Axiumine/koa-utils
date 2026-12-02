import { checkEmailLen } from '@lib/checkEmailLen.mjs'
import { EMAIL_MAX_LEN } from '@lib/Constants.mjs'
import { expect } from 'chai'

import { expectGraphQLError } from '../helpers/assertGraphQLError.mjs'

describe('checkEmailLen', () => {
	it('does not throw for normal email', () => {
		expect(() => checkEmailLen('a@b.it')).to.not.throw()
	})

	it('throws 400 Bad Request when empty', () => {
		expectGraphQLError(
			() => checkEmailLen(''),
			400,
			'Bad Request',
			'Email cannot be empty'
		)
	})

	it('throws 400 when length > EMAIL_MAX_LEN', () => {
		const long = 'a'.repeat(EMAIL_MAX_LEN + 1)
		expectGraphQLError(
			() => checkEmailLen(long),
			400,
			'Bad Request',
			`Email cannot exceed ${EMAIL_MAX_LEN} characters`
		)
	})

	it('does not throw at exactly EMAIL_MAX_LEN', () => {
		expect(() => checkEmailLen('a'.repeat(EMAIL_MAX_LEN))).to.not.throw()
	})

	// lone surrogate → encodeURI in link builders throws URIError → 500 + Sentry event. Must stop here as 400.
	for (const [label, email] of [
		['lone high surrogate', '\ud800@x.com'],
		['lone low surrogate', 'a\udc00b@x.com'],
		['high surrogate at the end', 'a@x.com\ud83d'],
		['reversed pair', '\ude00\ud83d@x.com']
	] as const) {
		it(`SECURITY: throws 400 for a ${label}`, () => {
			expectGraphQLError(() => checkEmailLen(email), 400, 'Bad Request', 'Email contains invalid characters')
		})
	}

	it('does not throw for a well-formed surrogate pair (astral character)', () => {
		expect(() => checkEmailLen('\ud83d\ude00@x.com')).to.not.throw()
	})

	it('does not throw for BMP non-ASCII characters', () => {
		expect(() => checkEmailLen('jos\u00e9@b\u00fccher.example')).to.not.throw()
	})

	it('reports the length before the characters when both are wrong', () => {
		expectGraphQLError(
			() => checkEmailLen('\ud800'.repeat(EMAIL_MAX_LEN + 1)),
			400,
			'Bad Request',
			`Email cannot exceed ${EMAIL_MAX_LEN} characters`
		)
	})
})
