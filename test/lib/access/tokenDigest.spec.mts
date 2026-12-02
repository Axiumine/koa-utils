/**
 * Tests for lib/access/tokenDigest.mts
 *
 * Contract: SHA-256 of the UTF-16 code units of the token, base64url, 43 chars, no padding. Same bytes the package's own
 * constant-time compare hashes (`digestSecret`) → stored form and compare form never drift apart.
 *
 * Pinned:
 * - known vector (algorithm + encoding + charset: sha1 / hex / utf8 / padded variant each fail it)
 * - utf16le, not utf8: lone surrogate and U+FFFD give 2 digests (utf8 map both to same bytes)
 * - 43 chars of `[A-Za-z0-9_-]` for any input, empty string included
 * - non-string → TypeError, no digest of "undefined", none of a Buffer / Uint8Array / DataView either
 * - digest of the digest ≠ digest → a digest never stands in for its token
 */
import { tokenDigest } from '@lib/access/tokenDigest.mjs'
import { expect } from 'chai'
import { createHash } from 'node:crypto'

import { STORED_A, STORED_B, TOKEN_A, TOKEN_B } from '../../helpers/tokenFixtures.mjs'

describe('tokenDigest', () => {
	it('known vector: the digest of a minted-shape token is the committed base64url text', () => {
		expect(tokenDigest(TOKEN_A)).to.equal('EKaF1UNg403qvnJKWFFkQlp-Lf-zSvsJmW71lzTD-0k')
		expect(tokenDigest('')).to.equal('47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU')
	})

	it('is SHA-256 over the UTF-16 code units, the same bytes digestSecret hashes', () => {
		const expected = createHash('sha256').update(TOKEN_B, 'utf16le').digest('base64url')

		expect(tokenDigest(TOKEN_B)).to.equal(expected)
		expect(tokenDigest(TOKEN_B)).to.not.equal(createHash('sha256').update(TOKEN_B, 'utf8').digest('base64url'))
	})

	it('a lone surrogate and U+FFFD have different digests (UTF-8 would map both to the same bytes)', () => {
		expect(tokenDigest('\ud800')).to.equal('IFAi40KLfIJ2zyR7NuTlEttWUeXLNHLCU9nuiTqKx1A')
		expect(tokenDigest('�')).to.equal('FcxE2l4pRyGg_BbI-5UjgtTcUduqKJUNmQOs-6wMzuU')
	})

	it('is 43 characters of base64url for any string: no padding, no "+", no "/"', () => {
		for (const token of [TOKEN_A, TOKEN_B, '', 'x', 'x'.repeat(100_000), 'é中😀', 'a/b+c==']) {
			expect(tokenDigest(token)).to.match(/^[A-Za-z0-9_-]{43}$/)
		}
	})

	it('is deterministic, and two tokens that differ in one char have different digests', () => {
		expect(tokenDigest(TOKEN_A)).to.equal(tokenDigest(TOKEN_A))
		expect(tokenDigest(TOKEN_A)).to.equal(STORED_A)
		expect(STORED_A).to.not.equal(STORED_B)
	})

	it('SECURITY: the digest is not the token, and the digest of a digest is a third value', () => {
		expect(tokenDigest(TOKEN_A)).to.not.equal(TOKEN_A)
		expect(tokenDigest(tokenDigest(TOKEN_A))).to.not.equal(tokenDigest(TOKEN_A))
	})

	it('throws a TypeError for a value that is not a string, never digesting "undefined"', () => {
		// binary views: node hash would take their bytes as they are and return a digest, so the guard must name them
		for (const bad of [undefined, null, 5, {}, [], Buffer.from('a'), new Uint8Array(2), new DataView(new ArrayBuffer(2))]) {
			expect(() => tokenDigest(bad as never), Object.prototype.toString.call(bad)).to.throw(TypeError)
		}
	})
})
