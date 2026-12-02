/**
 * Tests for private/lib/access/db/abandonFilter.mts
 *
 * Filter the default disposal writers run.
 *
 * Branches:
 * - no reason → address only (direct flow.deleteUserByEmail(email) call, as before)
 * - 'expired' → address + not valid + dateLastReq < 3 days ago
 * - any other reason ('strikes' stay in TAbandonReason, no guard pass it) → same filter as 'expired', never a counter
 *
 * Operators must survive mongoose `sanitizeFilter` (MongoDBConnect turn it on): bare `{ $ne: true }` become
 * `{ $eq: { $ne: true } }` → match nothing → abandoned row never disposed of. Real `mongoose.sanitizeFilter`
 * applied here, fake model alone would never see it.
 */
import { resolveVerifyEmailPaths } from '@lib/access/accessPaths.mjs'
import { buildAbandonFilter } from '@private/lib/access/db/abandonFilter.mjs'
import { expect } from 'chai'
import mongoose from 'mongoose'
import sinon from 'sinon'

const PATHS = resolveVerifyEmailPaths({ email: 'mail', valid: 'verified', requestTimes: 'tries', dateLastReq: 'askedAt' })

/** What mongo would receive: sanitizeFilter applied, symbols dropped by JSON. */
const afterSanitize = (filter: Record<string, unknown>): unknown => JSON.parse(JSON.stringify(mongoose.sanitizeFilter(filter)))

describe('buildAbandonFilter', () => {
	afterEach(() => sinon.restore())

	it('no reason → the address alone, nothing else', () => {
		expect(buildAbandonFilter(PATHS, 'a@x.com', undefined)).to.deep.equal({ mail: 'a@x.com' })
	})

	it("'strikes' → treated as 'expired': last requested before 3 days ago, no counter, operators survive sanitizeFilter", () => {
		// frozen clock → same cutoff for both reasons, compared whole
		const clock = sinon.useFakeTimers({ now: new Date('2026-06-15T12:00:00.000Z'), toFake: ['Date'] })
		try {
			const filter = buildAbandonFilter(PATHS, 'a@x.com', 'strikes')

			expect(afterSanitize(filter)).to.deep.equal(afterSanitize(buildAbandonFilter(PATHS, 'a@x.com', 'expired')))
			expect(Object.keys(filter)).to.deep.equal(['mail', 'verified', 'askedAt'])
			expect(filter).to.not.have.property('tries')
		} finally {
			clock.restore()
		}
	})

	it("'expired' → address, not yet verified, last requested before 3 days ago — and the operators survive sanitizeFilter", () => {
		// frozen clock → cutoff is exactly 3 calendar days before it, same arithmetic as the guard
		const clock = sinon.useFakeTimers({ now: new Date('2026-06-15T12:00:00.000Z'), toFake: ['Date'] })
		try {
			const expected = new Date()
			expected.setDate(expected.getDate() - 3)

			const filter = buildAbandonFilter(PATHS, 'a@x.com', 'expired')

			expect(afterSanitize(filter)).to.deep.equal({
				mail: 'a@x.com',
				verified: { $ne: true },
				askedAt: { $lt: expected.toISOString() }
			})
			expect(Object.keys(filter)).to.deep.equal(['mail', 'verified', 'askedAt'])
		} finally {
			clock.restore()
		}
	})

	// Cutoff = 3 CALENDAR days back, local time, NOT 72 h. Cases above recompute expected with same `setDate` arithmetic as src →
	// no teeth: `-72 h` or `setUTCDate` mutant equal on UTC host + in June. Here TZ pinned + expected = literal, never recomputed.
	// Europe/Rome: DST start 2026-03-29 → 71 h back. DST end 2026-10-25 → 73 h back. 72 h → 12:00Z, 12:00Z → both literals differ.
	for (const { now, cutoff, hours } of [
		{ now: '2026-03-30T12:00:00.000Z', cutoff: '2026-03-27T13:00:00.000Z', hours: 71 },
		{ now: '2026-10-26T12:00:00.000Z', cutoff: '2026-10-23T11:00:00.000Z', hours: 73 }
	]) {
		it(`'expired' → cutoff is 3 calendar days back across a daylight-saving change: ${hours} h in Europe/Rome, whatever the host zone`, () => {
			const savedTz = process.env['TZ']
			const clock = sinon.useFakeTimers({ now: new Date(now), toFake: ['Date'] })
			try {
				process.env['TZ'] = 'Europe/Rome'

				const filter = buildAbandonFilter(PATHS, 'a@x.com', 'expired')

				expect(afterSanitize(filter)).to.deep.equal({
					mail: 'a@x.com',
					verified: { $ne: true },
					askedAt: { $lt: cutoff }
				})
			} finally {
				clock.restore()
				if (savedTz === undefined) delete process.env['TZ']
				else process.env['TZ'] = savedTz
			}
		})
	}

	it('without trusted() sanitizeFilter would wrap the operator: proof the wrap above is load-bearing', () => {
		expect(afterSanitize({ verified: { $ne: true } })).to.deep.equal({ verified: { $eq: { $ne: true } } })
	})

	it('no reason carries a counter: a wrong hash never decides disposal', () => {
		for (const reason of ['strikes', 'expired'] as const) {
			expect(buildAbandonFilter(PATHS, 'a@x.com', reason)).to.not.have.property('tries')
		}
	})
})
