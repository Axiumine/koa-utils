/**
 * Tests for private/lib/access/parseStoredDate.mts
 *
 * Stored resetDateReq → Date, or null when no usable one.
 *
 * Branches:
 * - Date → copy, same instant
 * - parsable string → Date
 * - number → epoch ms (Number-typed column of a custom layout)
 * - undefined / null / NaN / garbage string / Invalid Date / boolean / object → null
 *
 * SECURITY: pin the NaN fail-open. Invalid Date → minElapsed NaN → every `>` / `>=` false → link never expire,
 * throttle never re-arm. Caller must get null, never an Invalid Date.
 */
import { parseStoredDate } from '@private/lib/access/parseStoredDate.mjs'
import { expect } from 'chai'

describe('parseStoredDate', () => {
	it('a Date → a Date at the same instant', () => {
		const stored = new Date('2025-06-15T12:00:00.123Z')

		const result = parseStoredDate(stored)

		expect(result).to.be.instanceOf(Date)
		expect(result?.getTime()).to.equal(stored.getTime())
	})

	it('an ISO string → the Date it names', () => {
		expect(parseStoredDate('2025-06-15T12:00:00.000Z')?.getTime()).to.equal(Date.UTC(2025, 5, 15, 12))
	})

	it('a number → epoch milliseconds, 0 included', () => {
		expect(parseStoredDate(1750000000000)?.getTime()).to.equal(1750000000000)
		expect(parseStoredDate(0)?.getTime()).to.equal(0)
	})

	for (const [label, value] of [
		['undefined', undefined],
		['null', null],
		['NaN', Number.NaN],
		['a string that is not a date', 'garbage'],
		['an empty string', ''],
		['an Invalid Date', new Date('garbage')],
		['a boolean', true],
		['an object', { when: 'now' }],
		['an array', [2025]]
	] as const) {
		it(`${label} → null`, () => {
			expect(parseStoredDate(value)).to.equal(null)
		})
	}
})
