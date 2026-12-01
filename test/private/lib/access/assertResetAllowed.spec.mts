/**
 * Tests for private/lib/access/assertResetAllowed.mts
 *
 * Every rejection = same 403 Forbidden → caller cannot tell unknown address, no pending reset, wrong
 * hash, expired link apart. Check order pinned by Sentry reports: only corrupt records report, plain wrong
 * hash, expiry and "no reset pending" stay silent.
 *
 * Sentry text fixed, no address: mutation is anonymous, so an address in the event = any caller plants real
 * users' addresses in a third party. Ordinary state (no reset pending) must report nothing → else any caller
 * burn the consumer's Sentry quota by probing registered addresses.
 *
 * Branches:
 * - record null → 403, no Sentry
 * - resetHash null + resetDateReq undefined (ordinary: no reset requested) → 403, NO Sentry
 * - resetHash null + resetDateReq defined (reset pending, hash gone = orphan) → 403 + Sentry "reset pending but no usable resetHash"
 * - resetDateReq null (explicit null stored, getResetPwd pass it through) → 403 + Sentry "resetHash set but resetDateReq missing"
 * - resetHash '' (consumer reader skip the default reader's empty check) → 403 before the compare, forced "equal" verdict no rescue
 * - hash wrong (differ, prefix, longer, empty, stored digest itself) → 403, no Sentry
 * - stored = digest (new rows) or raw 50 chars (rows before upgrade) → right token allowed; other shape → never matches
 * - SECURITY: stored digest submitted as the hash → 403 (digest never accepted through raw compare)
 * - link > 60 min → 403, exactly 60 min ok
 * - stored date not a date (garbage string, NaN, boolean, Invalid Date) → 403 (fail closed, NaN never > 60)
 * - stored date as epoch ms Number → parsed, expiry enforced
 * - fresh + right hash → returns, no throw
 */
import { assertResetAllowed } from '@private/lib/access/assertResetAllowed.mjs'
import type { IResetPwdRecord } from '@private/lib/access/db/getResetPwd.mjs'
import { tokenDigest } from '@lib/access/tokenDigest.mjs'
import { expect } from 'chai'
import sinon from 'sinon'
import { Types } from 'mongoose'

import { expectGraphQLErrorAsync } from '../../../helpers/assertGraphQLError.mjs'
import { ISentryProbe, startSentryProbe } from '../../../helpers/sentryProbeS2.mjs'
import { STORED_A, TOKEN_A, TOKEN_B } from '../../../helpers/tokenFixtures.mjs'
import { expectOneDigestCompare, releaseTimingSafeEqual, stubTimingSafeEqual } from '../../../helpers/timingSafeEqualProbe.mjs'

// ---------------------------------------------------------------------------

const NOW = new Date('2025-06-15T12:00:00.000Z')

const minutesAgo = (min: number) => new Date(NOW.getTime() - min * 60 * 1000)

function record(over: Partial<Record<keyof IResetPwdRecord, unknown>> = {}): IResetPwdRecord {
	return { _id: new Types.ObjectId(), resetDateReq: minutesAgo(1), resetHash: STORED_A, name: 'Ann', ...over } as IResetPwdRecord
}

/** assert fn throw sync → wrap in async so expectGraphQLErrorAsync can await it */
const attempt = (rec: IResetPwdRecord | null, hash: string) => async () => {
	assertResetAllowed(rec, hash)
}

describe('assertResetAllowed', () => {
	let clock: sinon.SinonFakeTimers
	let probe: ISentryProbe

	beforeEach(async () => {
		clock = sinon.useFakeTimers({ now: NOW, toFake: ['Date'] })
		probe = await startSentryProbe()
	})

	afterEach(async () => {
		await probe.stop()
		clock.restore()
		releaseTimingSafeEqual()
	})

	it('no record → 403, nothing reported', async () => {
		await expectGraphQLErrorAsync(attempt(null, TOKEN_A), 403, 'Forbidden')
		await probe.flush()

		expect(probe.texts()).to.deep.equal([])
	})

	it('SECURITY: no reset pending (hash null, date undefined) → 403 and nothing reported, the ordinary state of nearly every account', async () => {
		// getResetPwd yield resetHash null for every live account whose resetDateReq is undefined. Anonymous caller
		// loop a leaked address list → one Sentry event per address with the old code (quota burn, PII to third party).
		await expectGraphQLErrorAsync(attempt(record({ resetHash: null, resetDateReq: undefined }), 'anything'), 403, 'Forbidden')
		await probe.flush()

		expect(probe.texts()).to.deep.equal([])
	})

	it('reset pending but no usable hash (date defined, hash null) → 403 and the orphan reported once, without the address', async () => {
		await expectGraphQLErrorAsync(attempt(record({ resetHash: null }), 'anything'), 403, 'Forbidden')
		await probe.flush()

		expect(probe.texts()).to.deep.equal(['[updatePassword] reset pending but no usable resetHash'])
		expect(probe.texts().join(' ')).to.not.contain('@')
	})

	// '' = no secret: safeEqualSecret('', '') is true + `hash: String!` accept ''. Default reader (createGetResetPwd)
	// map '' → null, but updatePassword take an injectable reader and this fn is the compare itself → refuse here too.
	describe('SECURITY: stored hash is empty (a reader that did not map it to null)', () => {
		it('sent "" → 403, not allowed; reset pending so the orphan is reported once, without the address', async () => {
			await expectGraphQLErrorAsync(attempt(record({ resetHash: '' }), ''), 403, 'Forbidden')
			await probe.flush()

			expect(probe.texts()).to.deep.equal(['[updatePassword] reset pending but no usable resetHash'])
		})

		it('no date either → 403 and nothing reported, same as a null hash', async () => {
			await expectGraphQLErrorAsync(attempt(record({ resetHash: '', resetDateReq: undefined }), ''), 403, 'Forbidden')
			await probe.flush()

			expect(probe.texts()).to.deep.equal([])
		})

		it('a forced "equal" verdict cannot rescue it: refused before any digest compare', async () => {
			const timing = stubTimingSafeEqual(true)

			await expectGraphQLErrorAsync(attempt(record({ resetHash: '' }), 'anything'), 403, 'Forbidden')
			expect(timing.callCount).to.equal(0)
		})

		it('a stored hash of any other shape (one char) is no token: the same text sent is refused, nothing reported', async () => {
			await expectGraphQLErrorAsync(attempt(record({ resetHash: 'x' }), 'x'), 403, 'Forbidden')
			await probe.flush()

			expect(probe.texts()).to.deep.equal([])
		})
	})

	it('hash set but date explicit null → 403 and the inconsistency reported, without the address', async () => {
		await expectGraphQLErrorAsync(attempt(record({ resetDateReq: null }), TOKEN_A), 403, 'Forbidden')
		await probe.flush()

		expect(probe.texts()).to.deep.equal(['[updatePassword] resetHash set but resetDateReq missing'])
		expect(probe.texts().join(' ')).to.not.contain('@')
	})

	it('hash null is checked before the date: both null → hash report only (a stored null date counts as pending)', async () => {
		await expectGraphQLErrorAsync(attempt(record({ resetHash: null, resetDateReq: null }), 'x'), 403, 'Forbidden')
		await probe.flush()

		expect(probe.texts()).to.deep.equal(['[updatePassword] reset pending but no usable resetHash'])
	})

	for (const [label, sent] of [
		['different hash', TOKEN_B],
		['strict prefix of the token', TOKEN_A.slice(0, 49)],
		['token with 1 extra char', TOKEN_A + 'a'],
		['empty hash', ''],
		['literal "undefined"', 'undefined'],
		['the stored digest itself', STORED_A],
		['the stored digest hashed once more', tokenDigest(STORED_A)]
	] as const) {
		it(`wrong hash (${label}) → 403, nothing reported`, async () => {
			await expectGraphQLErrorAsync(attempt(record(), sent), 403, 'Forbidden')
			await probe.flush()

			expect(probe.texts()).to.deep.equal([])
		})
	}

	// 11.x: safeEqualSecret(non-string) = false → 403. prepareToken throws on it → check must own this case, not a 500.
	for (const [label, bad] of [
		['undefined', undefined],
		['null', null],
		['a number', 5],
		['an object', {}],
		['a Buffer holding the right token', Buffer.from(TOKEN_A)]
	] as const) {
		it(`SECURITY: a hash that is not a string (${label}) → 403, nothing reported, nothing compared`, async () => {
			const timing = stubTimingSafeEqual(true)

			await expectGraphQLErrorAsync(attempt(record(), bad as never), 403, 'Forbidden')
			await probe.flush()

			expect(probe.texts()).to.deep.equal([])
			expect(timing.called).to.equal(false)
		})
	}

	it('right hash but link 61 min old → 403', async () => {
		await expectGraphQLErrorAsync(attempt(record({ resetDateReq: minutesAgo(61) }), TOKEN_A), 403, 'Forbidden')
	})

	it('wrong hash is rejected before the age check: expired + wrong hash → still 403', async () => {
		await expectGraphQLErrorAsync(attempt(record({ resetDateReq: minutesAgo(600) }), TOKEN_B), 403, 'Forbidden')
	})

	it('right hash, link exactly 60 min old → allowed', () => {
		expect(() => assertResetAllowed(record({ resetDateReq: minutesAgo(60) }), TOKEN_A)).to.not.throw()
	})

	it('right hash, fresh link → allowed', () => {
		expect(() => assertResetAllowed(record(), TOKEN_A)).to.not.throw()
	})

	// revert call site to `resetHash !== hash` → every spec above stay green: same verdict per input.
	// Forced verdict split them → compare MUST go through matchesStoredToken → timingSafeEqual. Both stored shapes.
	for (const [label, stored] of [
		['digest', STORED_A],
		['raw token from before the upgrade', TOKEN_A]
	] as const) {
		it(`constant-time compare (stored ${label}): forced "equal" verdict allows a different hash, via 2 digests`, () => {
			const probe = stubTimingSafeEqual(true)

			expect(() => assertResetAllowed(record({ resetHash: stored }), TOKEN_B)).to.not.throw()
			expectOneDigestCompare(probe)
		})

		it(`constant-time compare (stored ${label}): forced "different" verdict rejects the matching token`, async () => {
			const probe = stubTimingSafeEqual(false)

			await expectGraphQLErrorAsync(attempt(record({ resetHash: stored }), TOKEN_A), 403, 'Forbidden')
			expectOneDigestCompare(probe)
		})
	}

	it('a raw 50-character token stored before the upgrade still allows the same token, and not another', async () => {
		expect(() => assertResetAllowed(record({ resetHash: TOKEN_A }), TOKEN_A)).to.not.throw()
		await expectGraphQLErrorAsync(attempt(record({ resetHash: TOKEN_A }), TOKEN_B), 403, 'Forbidden')
	})

	it('SECURITY: the stored digest submitted as the hash is refused: a digest is never accepted through a raw compare', async () => {
		await expectGraphQLErrorAsync(attempt(record({ resetHash: STORED_A }), STORED_A), 403, 'Forbidden')
		await probe.flush()

		expect(probe.texts()).to.deep.equal([])
	})

	it('SECURITY: a stored value of any other shape never matches, even the same text, and no compare is made', async () => {
		const timing = stubTimingSafeEqual(true)

		await expectGraphQLErrorAsync(attempt(record({ resetHash: 'goodHash' }), 'goodHash'), 403, 'Forbidden')
		expect(timing.callCount).to.equal(0)
	})

	it('string date from a custom reader is parsed: 5 min old ISO → allowed, 70 min old ISO → 403', async () => {
		expect(() => assertResetAllowed(record({ resetDateReq: minutesAgo(5).toISOString() }), TOKEN_A)).to.not.throw()
		await expectGraphQLErrorAsync(attempt(record({ resetDateReq: minutesAgo(70).toISOString() }), TOKEN_A), 403, 'Forbidden')
	})

	it('epoch-ms Number date (custom layout typing the column Number) is parsed: 5 min old → allowed, 70 min old → 403', async () => {
		expect(() => assertResetAllowed(record({ resetDateReq: minutesAgo(5).getTime() }), TOKEN_A)).to.not.throw()
		await expectGraphQLErrorAsync(attempt(record({ resetDateReq: minutesAgo(70).getTime() }), TOKEN_A), 403, 'Forbidden')
	})

	// Invalid Date → minElapsed NaN → `NaN > 60` false → link never expire. Old `new Date(String(x))` did exactly that
	// for a Number (String(1750...) is not a date string) and for any stored garbage. Fail closed instead.
	for (const [label, stored] of [
		['a string that is not a date', 'garbage'],
		['NaN', Number.NaN],
		['an Invalid Date', new Date('garbage')],
		['a boolean', true],
		['an object', { when: 'now' }]
	] as const) {
		it(`SECURITY: stored date is ${label} → 403 even with the right hash, never "valid forever"`, async () => {
			await expectGraphQLErrorAsync(attempt(record({ resetDateReq: stored }), TOKEN_A), 403, 'Forbidden')
		})
	}
})
