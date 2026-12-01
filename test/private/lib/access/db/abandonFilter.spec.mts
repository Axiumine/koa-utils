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

	it('without trusted() sanitizeFilter would wrap the operator: proof the wrap above is load-bearing', () => {
		expect(afterSanitize({ verified: { $ne: true } })).to.deep.equal({ verified: { $eq: { $ne: true } } })
	})

	it('no reason carries a counter: a wrong hash never decides disposal', () => {
		for (const reason of ['strikes', 'expired'] as const) {
			expect(buildAbandonFilter(PATHS, 'a@x.com', reason)).to.not.have.property('tries')
		}
	})
})
