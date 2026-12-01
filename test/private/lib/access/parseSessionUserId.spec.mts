import { parseSessionUserId } from '../../../../dist/private/lib/access/parseSessionUserId.mjs'
import { expect } from 'chai'
import { Types } from 'mongoose'

describe('parseSessionUserId', () => {
	it('returns an ObjectId for 24 lowercase hex digits', () => {
		const id = parseSessionUserId('507f1f77bcf86cd799439011')
		expect(id).to.be.instanceOf(Types.ObjectId)
		expect(id?.toHexString()).to.equal('507f1f77bcf86cd799439011')
	})

	it('returns an ObjectId for uppercase and mixed-case hex (the /i flag)', () => {
		expect(parseSessionUserId('507F1F77BCF86CD799439011')?.toHexString()).to.equal('507f1f77bcf86cd799439011')
		expect(parseSessionUserId('507f1F77bcF86cd799439011')?.toHexString()).to.equal('507f1f77bcf86cd799439011')
	})

	it('accepts the all-zero id and the all-f id (both ends of the hex range)', () => {
		expect(parseSessionUserId('0'.repeat(24))?.toHexString()).to.equal('0'.repeat(24))
		expect(parseSessionUserId('f'.repeat(24))?.toHexString()).to.equal('f'.repeat(24))
		expect(parseSessionUserId('F'.repeat(24))?.toHexString()).to.equal('f'.repeat(24))
	})

	it('SECURITY: undefined gives undefined, never a freshly minted random ObjectId', () => {
		// new Types.ObjectId(undefined) → random id → session of a user that exists nowhere.
		expect(parseSessionUserId(undefined)).to.equal(undefined)
	})

	const HEX = '507f1f77bcf86cd799439011'
	const NOT_STRINGS: Array<[string, unknown]> = [
		['null', null],
		['a number', 507],
		['an array holding the 24 hex digits', [HEX]],
		['a nested array holding the 24 hex digits', [[HEX]]],
		['a Buffer holding the 24 hex digits', Buffer.from(HEX)],
		['a String object holding the 24 hex digits', new String(HEX)],
		['an object whose toString gives the 24 hex digits', { toString: () => HEX }]
	]

	for (const [label, value] of NOT_STRINGS) {
		it(`SECURITY: rejects ${label}, never throws`, () => {
			// RegExp.test coerce arg → String(value) match regex → ObjectId ctor throw BSONError → 500 not 498.
			// typeof check before regex → undefined → caller answer 498.
			expect(() => parseSessionUserId(value)).to.not.throw()
			expect(parseSessionUserId(value)).to.equal(undefined)
		})
	}

	const REJECTED: Array<[string, string]> = [
		['empty string', ''],
		['non-hex word', 'zzz'],
		['24 chars, one non-hex digit at the end', '507f1f77bcf86cd79943901g'],
		['24 chars, one non-hex digit at the start', 'g07f1f77bcf86cd799439011'],
		['12 chars (bson 6 and older read them as raw bytes)', 'abcdefghijkl'],
		['23 hex digits', '507f1f77bcf86cd79943901'],
		['25 hex digits', '507f1f77bcf86cd7994390111'],
		['24 hex digits plus a trailing newline', '507f1f77bcf86cd799439011\n'],
		['24 hex digits plus a trailing space', '507f1f77bcf86cd799439011 '],
		['24 hex digits behind a leading space', ' 507f1f77bcf86cd799439011'],
		['two ids in a row', '507f1f77bcf86cd799439011507f1f77bcf86cd799439011'],
		['0x prefix', '0x507f1f77bcf86cd7994390'],
		['24 chars of punctuation', '-'.repeat(24)]
	]

	for (const [label, value] of REJECTED) {
		it(`SECURITY: rejects ${label}`, () => {
			expect(parseSessionUserId(value)).to.equal(undefined)
		})
	}
})
