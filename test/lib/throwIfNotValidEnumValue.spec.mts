import { throwIfNotValidEnumValue } from '@lib/throwIfNotValidEnumValue.mjs'
import { expect } from 'chai'

import { expectGraphQLError } from '../helpers/assertGraphQLError.mjs'

enum Color {
	red = 'red',
	blue = 'blue'
}

enum Code {
	one = 1,
	two = 2
}

// from 0 → value 0 falsy, member name 'blocked' → reverse entry '1' → 'blocked'
enum Status {
	active,
	blocked
}

enum Mixed {
	a = 1,
	b = 'x'
}

// string value 'a' = name of numeric member a → must stay a value
enum Tricky {
	a = 1,
	b = 'a'
}

enum Signed {
	down = -1,
	up = 1
}

describe('throwIfNotValidEnumValue', () => {
	it('passes when value is a string-enum member', () => {
		expect(() => throwIfNotValidEnumValue(Color, 'red')).to.not.throw()
	})

	it('passes when value is a numeric-enum member', () => {
		expect(() => throwIfNotValidEnumValue(Code, 1)).to.not.throw()
	})

	it('throws 400 when value missing from enum', () => {
		expectGraphQLError(
			() => throwIfNotValidEnumValue(Color, 'green'),
			400,
			'Bad Request',
			'Wrong enum value'
		)
	})

	it('throws on boolean (not in enum)', () => {
		expectGraphQLError(
			() => throwIfNotValidEnumValue(Color, true),
			400,
			'Bad Request',
			'Wrong enum value'
		)
	})

	// SECURITY: numeric enum object = value → name reverse entries. Names must not pass as values: a string 'blocked'
	// stored or compared against 0/1 corrupts data or skips logic.
	describe('SECURITY: reverse-mapping names of a numeric enum are not values', () => {
		const wrong = (fn: () => void) => expectGraphQLError(fn, 400, 'Bad Request', 'Wrong enum value')

		it('rejects the member name of an enum with explicit numbers', () => {
			wrong(() => throwIfNotValidEnumValue(Code, 'one'))
			wrong(() => throwIfNotValidEnumValue(Code, 'two'))
		})

		it('rejects the member names of an enum that starts at 0, and accepts its numbers (0 included)', () => {
			wrong(() => throwIfNotValidEnumValue(Status, 'blocked'))
			wrong(() => throwIfNotValidEnumValue(Status, 'active'))
			expect(() => throwIfNotValidEnumValue(Status, 0)).to.not.throw()
			expect(() => throwIfNotValidEnumValue(Status, 1)).to.not.throw()
		})

		it('still compares as is: the text of a number is not the number', () => {
			wrong(() => throwIfNotValidEnumValue(Status, '1'))
			wrong(() => throwIfNotValidEnumValue(Status, 2))
		})

		it('heterogeneous enum: accepts its number and its string value, rejects both member names', () => {
			expect(() => throwIfNotValidEnumValue(Mixed, 1)).to.not.throw()
			expect(() => throwIfNotValidEnumValue(Mixed, 'x')).to.not.throw()
			wrong(() => throwIfNotValidEnumValue(Mixed, 'a'))
			wrong(() => throwIfNotValidEnumValue(Mixed, 'b'))
		})

		it('heterogeneous enum: a string value that equals a numeric member name stays a value', () => {
			expect(() => throwIfNotValidEnumValue(Tricky, 'a')).to.not.throw()
			expect(() => throwIfNotValidEnumValue(Tricky, 1)).to.not.throw()
			wrong(() => throwIfNotValidEnumValue(Tricky, 'b'))
		})

		it('negative numbers: accepts them, rejects member name and its text', () => {
			expect(() => throwIfNotValidEnumValue(Signed, -1)).to.not.throw()
			expect(() => throwIfNotValidEnumValue(Signed, 1)).to.not.throw()
			wrong(() => throwIfNotValidEnumValue(Signed, 'down'))
			wrong(() => throwIfNotValidEnumValue(Signed, '-1'))
		})

		// old impl `includes` = SameValueZero → NaN member match NaN, 0 match -0. `===` break both. Reverse entry 'NaN' / '0' still filtered.
		it('compares like Array.prototype.includes: a NaN member accepts NaN, a -0 member accepts 0, names stay rejected', () => {
			const nan = { A: NaN, NaN: 'A' }
			expect(() => throwIfNotValidEnumValue(nan, NaN)).to.not.throw()
			wrong(() => throwIfNotValidEnumValue(nan, 'A'))
			wrong(() => throwIfNotValidEnumValue(nan, 'NaN'))
			const zero = { Z: -0, '0': 'Z' }
			expect(() => throwIfNotValidEnumValue(zero, 0)).to.not.throw()
			expect(() => throwIfNotValidEnumValue(zero, -0)).to.not.throw()
			wrong(() => throwIfNotValidEnumValue(zero, 'Z'))
		})

		it('string enum unchanged: values pass, member names that differ from the value do not', () => {
			expect(() => throwIfNotValidEnumValue({ k: 'v' }, 'v')).to.not.throw()
			wrong(() => throwIfNotValidEnumValue({ k: 'v' }, 'k'))
		})

		it('string values that point at each other are not reverse entries (value is not a number)', () => {
			const loop = { a: 'b', b: 'a' }
			expect(() => throwIfNotValidEnumValue(loop, 'a')).to.not.throw()
			expect(() => throwIfNotValidEnumValue(loop, 'b')).to.not.throw()
		})

		it('enum-shaped object with a numeric-looking key is not a TypeScript enum: its string value passes', () => {
			expect(() => throwIfNotValidEnumValue({ '1': 'one' }, 'one')).to.not.throw()
		})

		it('number value under the key of its own text is a value, not a reverse entry (value is not a string)', () => {
			expect(() => throwIfNotValidEnumValue({ '1': 1 }, 1)).to.not.throw()
		})
	})
})
