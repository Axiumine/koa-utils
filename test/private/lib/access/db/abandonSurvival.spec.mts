/**
 * Tests for the B-03 property across private/lib/access/db/{abandonFilter,deleteUserByEmail,abandonUser}.mts
 *
 * Property: row re-armed, re-created or activated while guard run → survive. Guard still throw EMAIL_CHECK_LINK.
 * Genuinely abandoned row → disposed. Filter-shape specs (deleteUserByEmail.spec, abandonUser.spec) pin the
 * wording of the filter, not the outcome: `$lt` where `$gt` belong, or a swapped field, pass them. Here the guards
 * (real) call the writers (real) over a tiny fake model that EVALUATE the filter against stored rows.
 *
 * Fake = server semantics where it matter: `$ne` match missing field, `$gte` / `$lt` never match missing or wrong
 * type. Filter pass through `mongoose.sanitizeFilter` first, as `MongoDBConnect` turn it on → operator without
 * `mongoose.trusted` become `{ $eq: {...} }`, match nothing → abandoned row never disposed → spec fail.
 *
 * Both default writers covered: 'delete' (deleteOne) and 'soft-delete' (updateOne $set tombstone).
 *
 * Clock frozen (Date only). Cutoff = 3 CALENDAR days back (setDate in local time, as guard + writer filter do), NOT
 * 72 h: across a DST change it is 71 h (spring) or 73 h (autumn). Boundary rows built from the same arithmetic.
 * DST cases pin `process.env['TZ']` themselves (restored after) → 71 h / 73 h real on any host, UTC incl. Host TZ
 * irrelevant. Fixed-72 h regression → fail on every host.
 */
import { DEFAULT_VERIFY_EMAIL_PATHS } from '@lib/access/accessPaths.mjs'
import { EMAIL_CHECK_LINK } from '@private/lib/access/Constants.mjs'
import { createAssertVerifyEmailAllowed } from '@private/lib/access/assertVerifyEmailAllowed.mjs'
import { createAbandonUser } from '@private/lib/access/db/abandonUser.mjs'
import { createHandleIfAccountDeleted } from '@private/lib/access/handleIfAccountDeleted.mjs'
import { createHandleIfAccountDisabled } from '@private/lib/access/handleIfAccountDisabled.mjs'
import { createHandleIfEmailAlreadyValid } from '@private/lib/access/handleIfEmailAlreadyValid.mjs'
import { createHandleIfHashBad } from '@private/lib/access/handleIfHashBad.mjs'
import { createHandleIfMoreThan3DaysPassed } from '@private/lib/access/handleIfMoreThan3DaysPassed.mjs'
import { expect } from 'chai'
import mongoose from 'mongoose'
import sinon from 'sinon'

import { fakeVerifyEmailMailer } from '../../../../helpers/fakeVerifyEmailMailer.mjs'
import { flushDetached } from '../../../../helpers/flushDetached.mjs'
import { STORED_A, TOKEN_A } from '../../../../helpers/tokenFixtures.mjs'

// ---------------------------------------------------------------------------

/** One stored account, flat: dotted path → value. */
type TRow = Record<string, unknown>

const P = DEFAULT_VERIFY_EMAIL_PATHS
const ADDRESS = 'pending@test.com'
const HOUR = 60 * 60 * 1000
const MINUTE = 60 * 1000

/** Default frozen instant: mid-June, no DST change within days in any zone. */
const NOW = new Date('2026-06-15T12:00:00.000Z')

/**
 * Frozen instant + zone pinned for it + hours from 3 calendar days back to it. Each DST instant sits just after a
 * change of its zone: US 2026-03-08 / 2026-11-01, EU 2026-03-29 / 2026-10-25 → 71 h (spring), 73 h (autumn).
 */
const WINDOW_CASES = [
	{ zone: 'UTC', instant: NOW, hours: 72 },
	{ zone: 'America/New_York', instant: new Date('2026-03-10T15:00:00.000Z'), hours: 71 },
	{ zone: 'Europe/Rome', instant: new Date('2026-03-30T10:00:00.000Z'), hours: 71 },
	{ zone: 'Europe/Rome', instant: new Date('2026-10-26T10:00:00.000Z'), hours: 73 },
	{ zone: 'America/New_York', instant: new Date('2026-11-03T15:00:00.000Z'), hours: 73 }
]

const hoursAgo = (h: number) => new Date(Date.now() - h * HOUR)

/** Instant 3 calendar days before the frozen clock, local-time arithmetic, same as handleIfMoreThan3DaysPassed + buildAbandonFilter. */
function threeCalendarDaysAgo(): Date {
	const cutoff = new Date()
	cutoff.setDate(cutoff.getDate() - 3)
	return cutoff
}

/** Pending registration the way setEmailHash leave it, with overrides. */
function pending(over: TRow = {}): TRow {
	return {
		[P.email]: ADDRESS,
		[P.valid]: false,
		[P.requestTimes]: 1,
		[P.dateLastReq]: new Date(),
		...over
	}
}

/** Mongo comparison of one stored value against one operator document. */
function operatorHolds(value: unknown, ops: Record<string, unknown>): boolean {
	return Object.entries(ops).every(([op, arg]) => {
		switch (op) {
			case '$ne':
				return value !== arg
			case '$gte':
				return typeof value === 'number' && value >= (arg as number)
			case '$lt':
				return value instanceof Date && value < (arg as Date)
			default:
				// `$eq` of a whole object (what sanitizeFilter make of an untrusted operator) → never equal a scalar
				return JSON.stringify(value) === JSON.stringify(arg)
		}
	})
}

/** Server-side match of `filter` against `row`, after the connection's sanitizeFilter. */
function matches(row: TRow, filter: Record<string, unknown>): boolean {
	return Object.entries(filter).every(([path, cond]) => {
		const value = row[path]
		return typeof cond === 'object' && cond !== null && !(cond instanceof Date)
			? operatorHolds(value, cond as Record<string, unknown>)
			: value === cond
	})
}

/** Stateful fake model: deleteOne / updateOne act on the first stored row the filter match. `writes` log each call, hit or miss. */
function fakeStore(rows: TRow[]) {
	const find = (filter: Record<string, unknown>) => rows.find((r) => matches(r, mongoose.sanitizeFilter(filter)))
	const writes: string[] = []

	return {
		rows,
		writes,
		model: {
			deleteOne: (filter: Record<string, unknown>) => {
				writes.push('deleteOne')
				const hit = find(filter)
				if (hit !== undefined) rows.splice(rows.indexOf(hit), 1)
				return Promise.resolve({ acknowledged: true, deletedCount: hit === undefined ? 0 : 1 })
			},
			updateOne: (filter: Record<string, unknown>, update: { $set: TRow }) => {
				writes.push('updateOne')
				const hit = find(filter)
				if (hit !== undefined) Object.assign(hit, update.$set)
				return Promise.resolve({ acknowledged: true, matchedCount: hit === undefined ? 0 : 1 })
			}
		} as never
	}
}

const MODES = ['delete', 'soft-delete'] as const

async function expectCheckLink(run: () => Promise<unknown>) {
	let caught: unknown
	try {
		await run()
	} catch (e) {
		caught = e
	}
	expect((caught as Error | undefined)?.message).to.equal(EMAIL_CHECK_LINK)
}

describe('SECURITY: disposal of an abandoned registration spares a row that changed under the guard', () => {
	let clock: sinon.SinonFakeTimers

	beforeEach(() => {
		clock = sinon.useFakeTimers({ now: NOW, toFake: ['Date'] })
	})

	afterEach(() => {
		clock.restore()
	})

	for (const mode of MODES) {
		describe(`mode '${mode}'`, () => {
			/** Real guards over the real writer for this mode, over a fake collection holding `rows`. */
			function setup(rows: TRow[]) {
				const store = fakeStore(rows)
				const abandon = createAbandonUser({ model: store.model, paths: P, mode })
				const mailer = fakeVerifyEmailMailer()
				const expired = createHandleIfMoreThan3DaysPassed(abandon, mailer)
				return {
					abandon,
					expired,
					mailer,
					writes: store.writes,
					/** Real guards of the activation route over the real writer: the order of the chain is what is under test. */
					chain: createAssertVerifyEmailAllowed({
						paths: P,
						handleIfEmailAlreadyValid: createHandleIfEmailAlreadyValid(mailer),
						handleIfHashBad: createHandleIfHashBad(sinon.stub().resolves() as never, mailer),
						handleIfMoreThan3DaysPassed: expired,
						handleIfAccountDeleted: createHandleIfAccountDeleted(mailer),
						handleIfAccountDisabled: createHandleIfAccountDisabled(mailer)
					}),
					/** Row was disposed of: gone from the collection ('delete') or tombstoned ('soft-delete'). */
					gone: (row: TRow) => (mode === 'delete' ? !rows.includes(row) : row[P.deleted] === true)
				}
			}

			// 'strikes' stays in TAbandonReason for consumer code that names it. No guard passes it. Default writer → expiry filter.
			describe("reason 'strikes' (no guard passes it any more: a default writer treats it as 'expired')", () => {
				it('a row at 5 strikes or more, last requested just now, survives: a counter disposes of nothing', async () => {
					const row = pending({ [P.requestTimes]: 9 })
					const t = setup([row])

					await t.abandon(ADDRESS, 'strikes')

					expect(t.gone(row)).to.equal(false)
				})

				it('a row at 1 strike, last requested 4 days ago, is disposed of: same filter as reason expired', async () => {
					const row = pending({ [P.requestTimes]: 1, [P.dateLastReq]: hoursAgo(96) })
					const t = setup([row])

					await t.abandon(ADDRESS, 'strikes')

					expect(t.gone(row)).to.equal(true)
				})

				it('a verified row survives even with an old date', async () => {
					const row = pending({ [P.valid]: true, [P.dateLastReq]: hoursAgo(96) })
					const t = setup([row])

					await t.abandon(ADDRESS, 'strikes')

					expect(t.gone(row)).to.equal(false)
				})
			})

			// B-02: flag guards run before the 3-day guard → flagged pending row never reaches a write
			describe('SECURITY: a deleted or disabled pending row is never disposed of by an expired link', () => {
				/** Row as the route reads it (nested), link older than 3 days, right hash. */
				const staleUser = (flags: Record<string, boolean>) => ({
					_id: new mongoose.Types.ObjectId(),
					account: {
						email: { hash: STORED_A, valid: false, dateLastReq: hoursAgo(96), requestTimes: 1 },
						...flags
					}
				})

				for (const flag of ['deleted', 'disabled'] as const) {
					it(`${flag}: the chain throws EMAIL_CHECK_LINK, nothing is written, the row stays as it was, the owner is told it is disabled`, async () => {
						const row = pending({ [P.dateLastReq]: hoursAgo(96), [P[flag]]: true })
						const t = setup([row])

						await expectCheckLink(() => t.chain(staleUser({ [flag]: true }), ADDRESS, TOKEN_A))
						await flushDetached()

						expect(t.writes).to.deep.equal([])
						expect(row[P[flag]]).to.equal(true)
						expect(t.mailer.accountDisabled.calledOnceWithExactly(ADDRESS)).to.equal(true)
						expect(t.mailer.hashReqTooOld.called).to.equal(false)
					})
				}

				it('a tombstone is not rewritten on repeated probes (the date of a Date tombstone does not move)', async () => {
					const tombstone = new Date('2026-06-01T00:00:00.000Z')
					const row = pending({ [P.dateLastReq]: hoursAgo(96), [P.deleted]: tombstone })
					const t = setup([row])

					for (let probe = 0; probe < 3; probe++) {
						await expectCheckLink(() => t.chain(staleUser({ deleted: true }), ADDRESS, TOKEN_A))
					}

					expect(t.writes).to.deep.equal([])
					expect(row[P.deleted]).to.equal(tombstone)
				})

				it('control: the same expired row with no flag is disposed of, so the cases above have teeth', async () => {
					const row = pending({ [P.dateLastReq]: hoursAgo(96) })
					const t = setup([row])

					await expectCheckLink(() => t.chain(staleUser({}), ADDRESS, TOKEN_A))
					await flushDetached()

					expect(t.writes).to.deep.equal([mode === 'delete' ? 'deleteOne' : 'updateOne'])
					expect(t.gone(row)).to.equal(true)
					expect(t.mailer.hashReqTooOld.calledOnceWithExactly(ADDRESS)).to.equal(true)
				})
			})

			describe("reason 'expired' (link older than 3 days)", () => {
				it('a row still unverified and last requested 4 days ago is disposed of, the guard throws', async () => {
					const stale = hoursAgo(96)
					const row = pending({ [P.dateLastReq]: stale })
					const t = setup([row])

					await expectCheckLink(() => t.expired(ADDRESS, stale))

					expect(t.gone(row)).to.equal(true)
				})

				it('a row re-armed meanwhile (setEmailHash wrote a fresh date) survives, the guard still throws', async () => {
					const row = pending({ [P.dateLastReq]: new Date() })
					const t = setup([row])

					// guard judged the snapshot it read earlier: 4 days old
					await expectCheckLink(() => t.expired(ADDRESS, hoursAgo(96)))

					expect(t.gone(row)).to.equal(false)
				})

				// TZ pinned per case, restored after (delete if unset before) → host TZ irrelevant
				describe('the window edge is 3 calendar days back, not a fixed 72 h', () => {
					let savedTz: string | undefined

					beforeEach(() => {
						savedTz = process.env['TZ']
					})

					afterEach(() => {
						if (savedTz === undefined) delete process.env['TZ']
						else process.env['TZ'] = savedTz
					})

					// each case: row 1 min inside window survives, row 1 min outside disposed. Edge = `hours` back, so 71 / 73 in DST
					for (const { zone, instant, hours } of WINDOW_CASES) {
						it(`a row last requested 1 minute inside the 3-day window survives, one 1 minute outside is disposed of (clock ${instant.toISOString()}, TZ ${zone})`, async () => {
							process.env['TZ'] = zone
							clock.setSystemTime(instant)
							const cutoff = threeCalendarDaysAgo().getTime()
							const inside = pending({ [P.dateLastReq]: new Date(cutoff + MINUTE), [P.email]: 'inside@test.com' })
							const outside = pending({ [P.dateLastReq]: new Date(cutoff - MINUTE), [P.email]: 'outside@test.com' })
							const t = setup([inside, outside])

							// zone took effect: edge `hours` back, 72 only off DST. Else case has no teeth
							expect((instant.getTime() - cutoff) / HOUR).to.equal(hours)

							await expectCheckLink(() => t.expired('inside@test.com', hoursAgo(96)))
							await expectCheckLink(() => t.expired('outside@test.com', hoursAgo(96)))

							expect(t.gone(inside)).to.equal(false)
							expect(t.gone(outside)).to.equal(true)
						})
					}
				})

				it('a row activated meanwhile survives even with its old date, the guard still throws', async () => {
					const row = pending({ [P.dateLastReq]: hoursAgo(96), [P.valid]: true })
					const t = setup([row])

					await expectCheckLink(() => t.expired(ADDRESS, hoursAgo(96)))

					expect(t.gone(row)).to.equal(false)
				})

				it('a row with no request date at all (activation unsets it) survives', async () => {
					const row = pending({ [P.valid]: false })
					delete row[P.dateLastReq]
					const t = setup([row])

					await expectCheckLink(() => t.expired(ADDRESS, hoursAgo(96)))

					expect(t.gone(row)).to.equal(false)
				})

				it("another address' row is never touched", async () => {
					const stale = hoursAgo(96)
					const mine = pending({ [P.dateLastReq]: stale })
					const other = pending({ [P.dateLastReq]: stale, [P.email]: 'other@test.com' })
					const t = setup([other, mine])

					await expectCheckLink(() => t.expired(ADDRESS, stale))

					expect(t.gone(mine)).to.equal(true)
					expect(t.gone(other)).to.equal(false)
				})
			})
		})
	}
})
