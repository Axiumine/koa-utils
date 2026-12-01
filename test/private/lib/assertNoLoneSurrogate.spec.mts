/**
 * Spec private/lib/assertNoLoneSurrogate.mts
 *
 * 1 check, 2 callers: `checkEmailLen` (before every resolver) + link builders of mail lib (caller may skip resolvers).
 * Lone surrogate → 400 `Email contains invalid characters`, never `URIError` from `encodeURI` / `encodeURIComponent`.
 */
import { assertNoLoneSurrogate } from '@private/lib/assertNoLoneSurrogate.mjs'
import { expect } from 'chai'

import { expectGraphQLError } from '../../helpers/assertGraphQLError.mjs'

describe('assertNoLoneSurrogate', () => {
	for (const [label, email] of [
		['lone high surrogate', '\ud800@x.com'],
		['lone low surrogate', 'a\udc00b@x.com'],
		['high surrogate at the end', 'a@x.com\ud83d'],
		['reversed pair', '\ude00\ud83d@x.com'],
		['the surrogate alone', '\ud800']
	] as const) {
		it(`throws 400 for a ${label}`, () => {
			expectGraphQLError(() => assertNoLoneSurrogate(email), 400, 'Bad Request', 'Email contains invalid characters')
		})
	}

	it('the reason it exists: encodeURI throws URIError on the same input', () => {
		// not a GraphQLError, no status → would reach client as 500 + Sentry event
		expect(() => encodeURI('\ud800@x.com')).to.throw(URIError)
		expect(() => encodeURIComponent('\ud800@x.com')).to.throw(URIError)
	})

	for (const [label, email] of [
		['an ordinary address', 'a@b.it'],
		['the empty string (length is checkEmailLen job)', ''],
		['a well-formed pair (astral character)', '😀@x.com'],
		['BMP non-ASCII', 'josé@bücher.example']
	] as const) {
		it(`does not throw for ${label}`, () => {
			expect(() => assertNoLoneSurrogate(email)).to.not.throw()
		})
	}
})
