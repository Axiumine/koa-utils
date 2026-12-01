/**
 * Tests for private/lib/access/db/abandonFilter.mts
 *
 * Filter the default disposal writers run.
 *
 * Branches:
 * - no reason → address only (direct flow.deleteUserByEmail(email) call, as before)
 * - 'strikes' → address + not valid + requestTimes >= 5
 * - 'expired' → address + not valid + dateLastReq < 3 days ago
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

	it("'strikes' → address, not yet verified, five strikes or more — and the operators survive sanitizeFilter", () => {
		const filter = buildAbandonFilter(PATHS, 'a@x.com', 'strikes')

		expect(afterSanitize(filter)).to.deep.equal({
			mail: 'a@x.com',
			verified: { $ne: true },
			tries: { $gte: 5 }
		})
		expect(Object.keys(filter)).to.deep.equal(['mail', 'verified', 'tries'])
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

	it('the reason filters differ: strikes never carry a date, expired never carry a counter', () => {
		expect(buildAbandonFilter(PATHS, 'a@x.com', 'strikes')).to.not.have.property('askedAt')
		expect(buildAbandonFilter(PATHS, 'a@x.com', 'expired')).to.not.have.property('tries')
	})
})
