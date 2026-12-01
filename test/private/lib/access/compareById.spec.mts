/**
 * Tests for private/lib/access/compareById.mts
 *
 * Comparator of 2 lean rows by `_id`, byte-wise over id text. Put the rows of one pending address in `_id` order in
 * memory (query has no sort) → row struck on a miss + row confirmed on a shared hash never depend on server order.
 *
 * Cases:
 * - lower id → negative, higher → positive, equal → 0 (ObjectId, string id)
 * - hex digits vs letters: byte order = numeric order (`09` < `0a`)
 * - Array sort with it → ascending, whatever input order
 * - no `_id` → text `undefined`, after every ObjectId
 */
import { compareById } from '@private/lib/access/compareById.mjs'
import { expect } from 'chai'
import { Types } from 'mongoose'

const row = (hex: string) => ({ _id: new Types.ObjectId(hex.padStart(24, '0')) })

describe('compareById', () => {
	it('lower id → negative, higher → positive, equal → 0', () => {
		expect(compareById(row('1'), row('2'))).to.be.lessThan(0)
		expect(compareById(row('2'), row('1'))).to.be.greaterThan(0)
		expect(compareById(row('2'), row('2'))).to.equal(0)
	})

	it('hex digit sorts before hex letter, same as the numeric order of the id', () => {
		expect(compareById(row('09'), row('0a'))).to.be.lessThan(0)
		expect(compareById(row('0f'), row('10'))).to.be.lessThan(0)
		expect(compareById(row('ff'), row('100'))).to.be.lessThan(0)
	})

	it('a plain string id is compared by its text too', () => {
		expect(compareById({ _id: 'a' }, { _id: 'b' })).to.be.lessThan(0)
		expect(compareById({ _id: 'b' }, { _id: 'a' })).to.be.greaterThan(0)
		expect(compareById({ _id: 'a' }, { _id: 'a' })).to.equal(0)
	})

	it('sorts an array ascending whatever the input order', () => {
		const rows = ['c2', 'a1', '0f', 'b0', '10'].map(row)

		const sorted = rows.toSorted(compareById).map((r) => r._id.toHexString().slice(-2))

		expect(sorted).to.deep.equal(['0f', '10', 'a1', 'b0', 'c2'])
	})

	it('a row with no _id (or a missing row) reads as the text undefined and sorts after every ObjectId', () => {
		expect(compareById({}, row('ffffffffffffffffffffffff'))).to.be.greaterThan(0)
		expect(compareById(row('ffffffffffffffffffffffff'), {})).to.be.lessThan(0)
		expect(compareById(undefined, row('1'))).to.be.greaterThan(0)
		expect(compareById({}, {})).to.equal(0)
	})
})
