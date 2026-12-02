/**
 * Tests for private/lib/access/matchesStoredToken.mts
 *
 * The one compare of a stored activation / email-change / reset token. Pinned here:
 * - stored shape picks the branch: 50 chars `[0-9a-v]` → raw (pre-upgrade) compare, 43 chars base64url → digest compare,
 *   anything else → no match, no compare at all
 * - SECURITY: stored digest submitted as the token never matches (digest never accepted through raw compare)
 * - SECURITY: submitted token hashed once by prepareToken, never by matchesStoredToken (digest input probe)
 * - constant time: forced timingSafeEqual verdict decides both branches (pair per branch), 1 compare of 2 x 32 bytes
 * - shape tests: every char-class edge, length edge, anchor, non-string
 */
import { tokenDigest } from '@lib/access/tokenDigest.mjs'
import {
	IPreparedToken,
	isDigestToken,
	isLegacyToken,
	matchesStoredToken,
	prepareToken
} from '@private/lib/access/matchesStoredToken.mjs'
import { digestSecret } from '@private/lib/access/safeEqualSecret.mjs'
import { expect } from 'chai'

import { probeDigestInputs } from '../../../helpers/digestInputProbe.mjs'
import { STORED_A, STORED_B, TOKEN_A, TOKEN_B } from '../../../helpers/tokenFixtures.mjs'
import { expectOneDigestCompare, releaseTimingSafeEqual, stubTimingSafeEqual } from '../../../helpers/timingSafeEqualProbe.mjs'

// prepared value, digest side = `text`. shape tests only
const preparedAs = (text: string): IPreparedToken => ({ ...prepareToken('x'), tokenDigest: text, tokenDigestHash: digestSecret(text) })

describe('matchesStoredToken', () => {
	afterEach(() => {
		releaseTimingSafeEqual()
	})

	describe('prepareToken', () => {
		it('keeps the raw text, its digest, the base64url text of that digest and the digest of that text', () => {
			const prepared = prepareToken(TOKEN_A)

			expect(prepared.raw).to.equal(TOKEN_A)
			expect(prepared.digest.equals(digestSecret(TOKEN_A))).to.equal(true)
			expect(prepared.tokenDigest).to.equal(tokenDigest(TOKEN_A))
			expect(prepared.tokenDigest).to.equal(STORED_A)
			expect(prepared.tokenDigestHash.equals(digestSecret(STORED_A))).to.equal(true)
		})

		it('hashes the submitted text once, and the 43-char text of its digest once, nothing else', () => {
			const submitted = 'x'.repeat(50_000)
			const fed = probeDigestInputs()

			const prepared = prepareToken(submitted)

			expect(fed).to.deep.equal([submitted, prepared.tokenDigest])
		})

		it('throws a TypeError for a value that is not a string', () => {
			expect(() => prepareToken(undefined as never)).to.throw(TypeError)
			expect(() => prepareToken(5 as never)).to.throw(TypeError)
		})

		// node hash take binary views as they are → without the typeof guard these give a digest of bytes, no throw
		it('throws a TypeError for a binary view too, never a digest of its bytes: Buffer, Uint8Array, DataView', () => {
			for (const bad of [Buffer.from('a'), new Uint8Array(2), new DataView(new ArrayBuffer(2)), null, {}, [], true]) {
				expect(() => prepareToken(bad as never), Object.prototype.toString.call(bad)).to.throw(TypeError, 'A token must be a string')
			}
		})

		it('feeds nothing to the hash when the value is not a string', () => {
			const fed = probeDigestInputs()

			expect(() => prepareToken(Buffer.from('a') as never)).to.throw(TypeError)

			expect(fed).to.deep.equal([])
		})
	})

	describe('isLegacyToken: exactly 50 chars of [0-9a-v]', () => {
		it('accepts a token made of the first, the last and the middle chars of each range', () => {
			for (const ch of ['0', '9', 'a', 'v', 'k', '5']) {
				expect(isLegacyToken(ch.repeat(50)), ch).to.equal(true)
			}
			expect(isLegacyToken(TOKEN_A)).to.equal(true)
		})

		it('refuses the chars just outside each range, and uppercase, in any position', () => {
			// '/' < 0, ':' > 9, '`' < a, 'w' > v
			for (const ch of ['/', ':', '`', 'w', 'z', 'A', 'V', '-', '_', ' ', '\n']) {
				expect(isLegacyToken(ch.repeat(50)), ch).to.equal(false)
				expect(isLegacyToken(ch + 'a'.repeat(49)), `first ${ch}`).to.equal(false)
				expect(isLegacyToken('a'.repeat(49) + ch), `last ${ch}`).to.equal(false)
			}
		})

		it('refuses 49 and 51 chars, and the empty string', () => {
			expect(isLegacyToken('a'.repeat(49))).to.equal(false)
			expect(isLegacyToken('a'.repeat(51))).to.equal(false)
			expect(isLegacyToken('')).to.equal(false)
		})

		it('refuses a valid token with anything before or after it (both anchors, trailing newline too)', () => {
			expect(isLegacyToken(' ' + TOKEN_A)).to.equal(false)
			expect(isLegacyToken(TOKEN_A + ' ')).to.equal(false)
			expect(isLegacyToken('\n' + TOKEN_A)).to.equal(false)
			expect(isLegacyToken(TOKEN_A + '\n')).to.equal(false)
			expect(isLegacyToken(TOKEN_A + TOKEN_A)).to.equal(false)
		})

		it('refuses a value that is not a string, a String object included', () => {
			for (const bad of [undefined, null, 5, {}, [TOKEN_A], new String(TOKEN_A)]) {
				expect(isLegacyToken(bad), String(bad)).to.equal(false)
			}
		})
	})

	describe('isDigestToken: exactly 43 chars of base64url', () => {
		it('accepts the first, the last and the middle chars of each range, "-" and "_" included', () => {
			for (const ch of ['A', 'Z', 'a', 'z', '0', '9', 'M', 'm', '5', '-', '_']) {
				expect(isDigestToken(ch.repeat(43)), ch).to.equal(true)
			}
			expect(isDigestToken(STORED_A)).to.equal(true)
		})

		it('refuses the chars just outside each range and the standard base64 ones, in any position', () => {
			// '@' < A, '[' > Z, '`' < a, '{' > z, '/' < 0, ':' > 9, '+' '/' '=' = std base64
			for (const ch of ['@', '[', '`', '{', '/', ':', '+', '=', '.', ' ', '\n', '~']) {
				expect(isDigestToken(ch.repeat(43)), ch).to.equal(false)
				expect(isDigestToken(ch + 'A'.repeat(42)), `first ${ch}`).to.equal(false)
				expect(isDigestToken('A'.repeat(42) + ch), `last ${ch}`).to.equal(false)
			}
		})

		it('refuses 42 and 44 chars, and the empty string', () => {
			expect(isDigestToken('A'.repeat(42))).to.equal(false)
			expect(isDigestToken('A'.repeat(44))).to.equal(false)
			expect(isDigestToken('')).to.equal(false)
		})

		it('refuses a valid digest with anything before or after it (both anchors, trailing newline too)', () => {
			expect(isDigestToken(' ' + STORED_A)).to.equal(false)
			expect(isDigestToken(STORED_A + ' ')).to.equal(false)
			expect(isDigestToken('\n' + STORED_A)).to.equal(false)
			expect(isDigestToken(STORED_A + '\n')).to.equal(false)
		})

		it('refuses a value that is not a string, a String object included', () => {
			for (const bad of [undefined, null, 5, {}, [STORED_A], new String(STORED_A)]) {
				expect(isDigestToken(bad), String(bad)).to.equal(false)
			}
		})
	})

	describe('stored digest', () => {
		it('matches the token it is the digest of, and no other', () => {
			expect(matchesStoredToken(prepareToken(TOKEN_A), STORED_A)).to.equal(true)
			expect(matchesStoredToken(prepareToken(TOKEN_B), STORED_A)).to.equal(false)
			expect(matchesStoredToken(prepareToken(TOKEN_A), STORED_B)).to.equal(false)
		})

		it('matches a submitted token of any shape whose digest it is (the shape rule is for the stored side)', () => {
			expect(matchesStoredToken(prepareToken('correctHash'), tokenDigest('correctHash'))).to.equal(true)
			expect(matchesStoredToken(prepareToken('correctHas'), tokenDigest('correctHash'))).to.equal(false)
		})

		// digest read off DB copy, sent as token → raw compare would accept it
		it('SECURITY: the stored digest submitted as the token never matches, nor does its own digest', () => {
			expect(matchesStoredToken(prepareToken(STORED_A), STORED_A)).to.equal(false)
			expect(matchesStoredToken(prepareToken(tokenDigest(STORED_A)), STORED_A)).to.equal(false)
		})
	})

	describe('stored raw token from before the upgrade', () => {
		it('matches the same token, and no other', () => {
			expect(matchesStoredToken(prepareToken(TOKEN_A), TOKEN_A)).to.equal(true)
			expect(matchesStoredToken(prepareToken(TOKEN_B), TOKEN_A)).to.equal(false)
			expect(matchesStoredToken(prepareToken(STORED_A), TOKEN_A)).to.equal(false)
		})

		it('does not match the digest of its own token: the raw side is compared as raw text only', () => {
			expect(matchesStoredToken(prepareToken(tokenDigest(TOKEN_A)), TOKEN_A)).to.equal(false)
		})

		it('every char of the alphabet and the boundary lengths: only an exact 50-char token is a raw token', () => {
			for (const ch of ['0', '9', 'a', 'v']) {
				const token = ch.repeat(50)
				expect(matchesStoredToken(prepareToken(token), token), ch).to.equal(true)
			}
			for (const token of ['a'.repeat(49), 'a'.repeat(51), 'w'.repeat(50), ' ' + 'a'.repeat(50), 'a'.repeat(50) + '\n']) {
				expect(matchesStoredToken(prepareToken(token), token), JSON.stringify(token)).to.equal(false)
			}
		})
	})

	describe('SECURITY: a stored value of any other shape never matches, and nothing is compared', () => {
		for (const [label, stored] of [
			['empty string', ''],
			['49 chars of the token alphabet', TOKEN_A.slice(0, 49)],
			['51 chars of the token alphabet', TOKEN_A + 'a'],
			['50 chars with one outside [0-9a-v]', 'w' + TOKEN_A.slice(1)],
			['42 chars of base64url', STORED_A.slice(0, 42)],
			['44 chars of base64url', STORED_A + 'A'],
			['43 chars with a base64 "+"', STORED_A.slice(0, 42) + '+'],
			['the literal "undefined"', 'undefined'],
			['undefined', undefined],
			['null', null],
			['a number', 5],
			['an object', {}],
			['an array holding a digest', [STORED_A]]
		] as const) {
			it(`${label}: no match, even the same text sent, and a forced "equal" verdict is never asked`, () => {
				const probe = stubTimingSafeEqual(true)
				const sent = typeof stored === 'string' ? stored : String(stored)

				expect(matchesStoredToken(prepareToken(sent), stored)).to.equal(false)
				expect(probe.called).to.equal(false)
			})
		}

		it('43 chars whose shape is right match only through the digest of the submitted token (shape tests with a built prepared value)', () => {
			for (const ch of ['A', 'Z', 'a', 'z', '0', '9', '-', '_']) {
				const digest = ch.repeat(43)
				expect(matchesStoredToken(preparedAs(digest), digest), ch).to.equal(true)
			}
			for (const ch of ['@', '[', '`', '{', '/', ':', '+', '=']) {
				const digest = ch.repeat(43)
				expect(matchesStoredToken(preparedAs(digest), digest), ch).to.equal(false)
			}
			for (const digest of ['A'.repeat(42), 'A'.repeat(44), ' ' + 'A'.repeat(43), 'A'.repeat(43) + '\n']) {
				expect(matchesStoredToken(preparedAs(digest), digest), JSON.stringify(digest)).to.equal(false)
			}
		})
	})

	describe('an empty submitted token', () => {
		// stored digest of '' = a value a consumer's own code could have written → without the guard a bare `''` verifies
		it('SECURITY: never matches, not even the stored digest of the empty string', () => {
			expect(matchesStoredToken(prepareToken(''), tokenDigest(''))).to.equal(false)
		})

		it('SECURITY: no compare is asked for it, so a forced "equal" verdict cannot accept it', () => {
			const probe = stubTimingSafeEqual(true)

			expect(matchesStoredToken(prepareToken(''), tokenDigest(''))).to.equal(false)
			expect(matchesStoredToken(prepareToken(''), STORED_A)).to.equal(false)
			expect(matchesStoredToken(prepareToken(''), TOKEN_A)).to.equal(false)
			expect(probe.called).to.equal(false)
		})

		it('refuses only the empty text: a one-character token still matches its own digest', () => {
			expect(matchesStoredToken(prepareToken('x'), tokenDigest('x'))).to.equal(true)
			expect(matchesStoredToken(prepareToken(' '), tokenDigest(' '))).to.equal(true)
		})
	})

	describe('constant-time compare: a forced timingSafeEqual verdict decides each branch', () => {
		for (const [label, stored] of [
			['stored digest', STORED_B],
			['stored raw token', TOKEN_B]
		] as const) {
			it(`${label}: forced "equal" accepts a different token, with 1 compare of 2 digests of 32 bytes`, () => {
				const probe = stubTimingSafeEqual(true)

				expect(matchesStoredToken(prepareToken(TOKEN_A), stored)).to.equal(true)
				expectOneDigestCompare(probe)
			})

			it(`${label}: forced "different" rejects the matching token, with 1 compare of 2 digests of 32 bytes`, () => {
				const probe = stubTimingSafeEqual(false)

				expect(matchesStoredToken(prepareToken(TOKEN_B), stored)).to.equal(false)
				expectOneDigestCompare(probe)
			})
		}

		it('the stored-digest branch compares the digest of the submitted token, the raw branch the digest of the raw text', () => {
			const probe = stubTimingSafeEqual(true)

			matchesStoredToken(prepareToken(TOKEN_A), STORED_B)
			const [digestSide] = probe.firstCall.args as [Buffer, Buffer]
			expect(digestSide.equals(digestSecret(STORED_A))).to.equal(true)

			matchesStoredToken(prepareToken(TOKEN_A), TOKEN_B)
			const [rawSide] = probe.secondCall.args as [Buffer, Buffer]
			expect(rawSide.equals(digestSecret(TOKEN_A))).to.equal(true)
		})
	})

	describe('SECURITY: the submitted token is hashed by prepareToken only', () => {
		for (const [label, stored] of [
			['stored digest', STORED_B],
			['stored raw token', TOKEN_B]
		] as const) {
			it(`${label}: matchesStoredToken feeds nothing but the stored value to the hash, for a huge submitted value`, () => {
				const submitted = 'x'.repeat(50_000)
				const prepared = prepareToken(submitted)
				const fed = probeDigestInputs()

				expect(matchesStoredToken(prepared, stored)).to.equal(false)
				expect(fed).to.deep.equal([stored])
			})
		}

		it('100 rows cost 100 hashes of stored values and none of the submitted token', () => {
			const submitted = 'x'.repeat(50_000)
			const prepared = prepareToken(submitted)
			const rows = Array.from({ length: 100 }, (_, i) => tokenDigest(`row${i}`))
			const fed = probeDigestInputs()

			for (const row of rows) {
				matchesStoredToken(prepared, row)
			}

			expect(fed).to.deep.equal(rows)
		})
	})
})
