/**
 * Tests for lib/access/isStampCurrent.mts
 *
 * Rule table: stamped session ↔ valid only if equal to mark, absent mark never match. Legacy session (no field) ↔ valid while
 * mark absent or seed 's…', dead from first revoke mark 'r…'.
 */
import { isStampCurrent } from '@lib/access/isStampCurrent.mjs'
import { expect } from 'chai'

const SEED = `s${'a'.repeat(32)}`
const OTHER_SEED = `s${'b'.repeat(32)}`
const REVOKED = `r${'c'.repeat(32)}`
const OTHER_REVOKED = `r${'d'.repeat(32)}`

describe('lib/access/isStampCurrent', () => {
	describe('stamped session (has a stamp field)', () => {
		it('is current when the stamp equals the seed mark', () => {
			expect(isStampCurrent(SEED, SEED)).to.equal(true)
		})

		it('is current when the stamp equals a revoke mark (a session made after the revoke)', () => {
			expect(isStampCurrent(REVOKED, REVOKED)).to.equal(true)
		})

		it('is not current when the stamp differs from the mark', () => {
			expect(isStampCurrent(SEED, OTHER_SEED)).to.equal(false)
			expect(isStampCurrent(SEED, REVOKED)).to.equal(false)
			expect(isStampCurrent(REVOKED, OTHER_REVOKED)).to.equal(false)
		})

		it('is not current when the mark is absent: a lost mark fails closed', () => {
			expect(isStampCurrent(SEED, null)).to.equal(false)
			expect(isStampCurrent(REVOKED, null)).to.equal(false)
		})

		it('is not current when the mark is undefined (mistyped stub, plain JS caller): same as null', () => {
			expect(isStampCurrent(SEED, undefined)).to.equal(false)
			expect(isStampCurrent(REVOKED, undefined)).to.equal(false)
			expect(isStampCurrent('', undefined)).to.equal(false)
		})

		it('treats the empty string as a stamp, not as a missing field', () => {
			expect(isStampCurrent('', null)).to.equal(false)
			expect(isStampCurrent('', SEED)).to.equal(false)
			expect(isStampCurrent('', REVOKED)).to.equal(false)
		})

		it('compares the whole text, case sensitive', () => {
			expect(isStampCurrent(SEED.toUpperCase(), SEED)).to.equal(false)
			expect(isStampCurrent(`${SEED}x`, SEED)).to.equal(false)
		})
	})

	describe('legacy session (no stamp field)', () => {
		it('is current while the mark is absent', () => {
			expect(isStampCurrent(undefined, null)).to.equal(true)
		})

		it('is current while the mark is undefined (mistyped stub, plain JS caller): same as null, no TypeError', () => {
			expect(isStampCurrent(undefined, undefined)).to.equal(true)
		})

		it('is current while the mark is a seed', () => {
			expect(isStampCurrent(undefined, SEED)).to.equal(true)
			expect(isStampCurrent(undefined, OTHER_SEED)).to.equal(true)
		})

		it('is not current once the mark is a revoke mark', () => {
			expect(isStampCurrent(undefined, REVOKED)).to.equal(false)
		})

		it('is not current for an empty-string mark', () => {
			expect(isStampCurrent(undefined, '')).to.equal(false)
		})

		it('only looks at the first character of the mark', () => {
			expect(isStampCurrent(undefined, 'x-s')).to.equal(false)
			expect(isStampCurrent(undefined, 's')).to.equal(true)
		})
	})
})
