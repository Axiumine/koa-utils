/**
 * Tests for private/lib/access/safeEqualSecret.mts
 *
 * Contract: for 2 strings result = exactly `a === b`. Non-string either side → false (fail closed).
 * Compare run on sha256 digests → equal-length buffers whatever input length → no throw from
 * timingSafeEqual, no length leak.
 *
 * Mutants pinned here:
 * - lone surrogates: UTF-8 encode map every lone surrogate to U+FFFD → 2 different strings share a
 *   digest → compare true. Digest must use utf16le → 'utf16le' mutant to default die only on these.
 * - type guard on `a` (`&&` → `||`, guard dropped): digest(undefined) throw TypeError → non-string `a` die.
 * - type guard on stored side in safeEqualToDigest: same TypeError → non-string stored die.
 *
 * digestSecret + safeEqualToDigest = same verdict as safeEqualSecret, submitted side digested once for N compares.
 */
import { digestSecret, safeEqualSecret, safeEqualToDigest } from '@private/lib/access/safeEqualSecret.mjs'
import { expect } from 'chai'
import crypto from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import sinon from 'sinon'

// ---------------------------------------------------------------------------

describe('safeEqualSecret', () => {
	afterEach(() => {
		sinon.restore()
		syncBuiltinESMExports()
	})

	it('equal strings → true', () => {
		expect(safeEqualSecret('correctHash', 'correctHash')).to.equal(true)
	})

	it('same length, 1 char differs → false', () => {
		expect(safeEqualSecret('correctHash', 'correctHasH')).to.equal(false)
	})

	it('different length: strict prefix either way → false, no throw', () => {
		expect(safeEqualSecret('correctHash', 'correctHas')).to.equal(false)
		expect(safeEqualSecret('correctHas', 'correctHash')).to.equal(false)
	})

	it('empty vs empty → true, empty vs non-empty → false', () => {
		expect(safeEqualSecret('', '')).to.equal(true)
		expect(safeEqualSecret('', 'x')).to.equal(false)
		expect(safeEqualSecret('x', '')).to.equal(false)
	})

	it('fail closed: undefined on either side → false, undefined vs undefined too', () => {
		expect(safeEqualSecret(undefined, 'x')).to.equal(false)
		expect(safeEqualSecret('x', undefined)).to.equal(false)
		expect(safeEqualSecret(undefined, undefined)).to.equal(false)
	})

	it('fail closed: null on either side → false, null vs null too', () => {
		expect(safeEqualSecret(null, 'x')).to.equal(false)
		expect(safeEqualSecret('x', null)).to.equal(false)
		expect(safeEqualSecret(null, null)).to.equal(false)
	})

	it('fail closed: number, object, Buffer never equal a string, even same text', () => {
		expect(safeEqualSecret(1234, '1234')).to.equal(false)
		expect(safeEqualSecret('1234', 1234)).to.equal(false)
		expect(safeEqualSecret({ toString: () => 'x' }, 'x')).to.equal(false)
		expect(safeEqualSecret('x', Buffer.from('x'))).to.equal(false)
	})

	it('multi-byte: equal → true, different → false', () => {
		expect(safeEqualSecret('pässwörd-日本語-🔑', 'pässwörd-日本語-🔑')).to.equal(true)
		expect(safeEqualSecret('pässwörd-日本語-🔑', 'pässwörd-日本語-🗝')).to.equal(false)
	})

	it('multi-byte: precomposed vs decomposed é are different strings → false, like ===', () => {
		// string widen: TS see NFC vs NFD literals as no-overlap
		expect(('é' as string) === 'é').to.equal(false)
		expect(safeEqualSecret('é', 'é')).to.equal(false)
	})

	it('lone surrogates: 2 different ones are different → false, same one equal → true', () => {
		// UTF-8 would turn both into U+FFFD → equal digests
		expect(safeEqualSecret('\ud800', '\udfff')).to.equal(false)
		expect(safeEqualSecret('a\ud800b', 'a\udfffb')).to.equal(false)
		expect(safeEqualSecret('\ud800', '\ud800')).to.equal(true)
	})

	it('lone surrogate never equals the replacement character it would encode to', () => {
		expect(safeEqualSecret('\ud800', '�')).to.equal(false)
	})

	it('result equals === on a matrix of string pairs', () => {
		const samples = ['', 'a', 'A', 'ab', 'abc', 'abd', ' abc', 'abc ', '0', '00', 'é', 'é', '\ud800', '�', '日本']
		for (const a of samples) {
			for (const b of samples) {
				expect(safeEqualSecret(a, b), JSON.stringify([a, b])).to.equal(a === b)
			}
		}
	})

	it('hands timingSafeEqual 2 digests of 32 bytes each whatever the input length, never the raw secret', () => {
		const spy = sinon.stub(crypto, 'timingSafeEqual').callsFake(() => true)
		syncBuiltinESMExports()

		safeEqualSecret('short', 'a-much-longer-secret-than-the-first-one')

		expect(spy.calledOnce).to.equal(true)
		const [left, right] = spy.firstCall.args as [Buffer, Buffer]
		expect(left.length).to.equal(32)
		expect(right.length).to.equal(32)
		expect(left.equals(Buffer.from('short'))).to.equal(false)
		expect(left.equals(right)).to.equal(false)
	})

	it('no timingSafeEqual call when a side is not a string', () => {
		const spy = sinon.stub(crypto, 'timingSafeEqual').callsFake(() => true)
		syncBuiltinESMExports()

		expect(safeEqualSecret(undefined, 'x')).to.equal(false)
		expect(safeEqualSecret('x', null)).to.equal(false)

		expect(spy.called).to.equal(false)
	})

	describe('digestSecret + safeEqualToDigest (submitted side digested once)', () => {
		it('digestSecret → 32-byte sha256 of the utf16le code units', () => {
			const d = digestSecret('abc')
			expect(d.length).to.equal(32)
			expect(d.equals(crypto.createHash('sha256').update('abc', 'utf16le').digest())).to.equal(true)
			// utf8 digest differ → utf16le mutant to default die
			expect(d.equals(crypto.createHash('sha256').update('abc').digest())).to.equal(false)
		})

		it('same verdict as safeEqualSecret on a matrix of pairs, non-strings on the stored side too', () => {
			const samples = ['', 'a', 'ab', 'abc', 'é', 'é', '\ud800', '\udfff', '�', '日本']
			for (const a of samples) {
				for (const b of [...samples, undefined, null, 1234, Buffer.from(a)]) {
					expect(safeEqualToDigest(digestSecret(a), b), JSON.stringify([a, String(b)])).to.equal(safeEqualSecret(a, b))
				}
			}
		})

		it('stored side that is not a string → false, timingSafeEqual never reached', () => {
			const spy = sinon.stub(crypto, 'timingSafeEqual').callsFake(() => true)
			syncBuiltinESMExports()

			expect(safeEqualToDigest(digestSecret('x'), undefined)).to.equal(false)
			expect(safeEqualToDigest(digestSecret('x'), null)).to.equal(false)
			expect(safeEqualToDigest(digestSecret('x'), 7)).to.equal(false)

			expect(spy.called).to.equal(false)
		})

		it('one timingSafeEqual per stored value, handed the precomputed digest and the 32-byte stored digest', () => {
			const spy = sinon.stub(crypto, 'timingSafeEqual').callsFake(() => false)
			syncBuiltinESMExports()
			const submitted = digestSecret('submitted')

			safeEqualToDigest(submitted, 'first')
			safeEqualToDigest(submitted, 'second')

			expect(spy.callCount).to.equal(2)
			for (const call of spy.getCalls()) {
				const [left, right] = call.args as [Buffer, Buffer]
				expect(left).to.equal(submitted)
				expect(right.length).to.equal(32)
			}
		})
	})
})
