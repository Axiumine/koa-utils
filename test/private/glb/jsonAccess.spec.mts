import { childOf, countOf, field, isCount, isObject, itemOf, listOf } from '@private/glb/jsonAccess.mjs'
import { expect } from 'chai'

describe('private/glb/jsonAccess', () => {
	it('isObject accepts a plain object only', () => {
		expect(isObject({})).to.equal(true)
		expect(isObject({ a: 1 })).to.equal(true)
		for (const value of [null, undefined, [], [1], 'x', 5, true]) {
			expect(isObject(value), String(value)).to.equal(false)
		}
	})

	it('listOf returns an array as is and anything else as an empty list', () => {
		const list = [1, 2]
		expect(listOf(list)).to.equal(list)
		for (const value of [undefined, null, {}, 'ab', 3]) {
			expect(listOf(value)).to.deep.equal([])
		}
	})

	it('countOf keeps a safe non-negative integer and maps everything else to 0', () => {
		expect(countOf(7)).to.equal(7)
		expect(countOf(0)).to.equal(0)
		expect(countOf(Number.MAX_SAFE_INTEGER)).to.equal(Number.MAX_SAFE_INTEGER)
		for (const value of [-1, -0.5, 1.5, NaN, Infinity, 2 ** 53, '5', null, undefined, {}, [5]]) {
			expect(countOf(value), String(value)).to.equal(0)
		}
	})

	it('isCount accepts a non-negative safe integer number and nothing else', () => {
		for (const value of [0, 1, 7, Number.MAX_SAFE_INTEGER]) {
			expect(isCount(value), String(value)).to.equal(true)
		}
		// string + array + null → reader coerce to number, so none is a count
		for (const value of [-1, 1.5, 0.1, NaN, Infinity, -Infinity, 2 ** 53, 1e300, '5', '', null, undefined, true, {}, [5], [], 5n]) {
			expect(isCount(value), String(value)).to.equal(false)
		}
	})

	it('field reads own properties only, never the prototype', () => {
		const object: Record<string, unknown> = { a: 1, undef: undefined }
		expect(field(object, 'a')).to.equal(1)
		expect(field(object, 'missing')).to.equal(undefined)
		for (const key of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
			expect(field(object, key), key).to.equal(undefined)
		}
		// JSON.parse makes __proto__ an own key
		const parsed = JSON.parse('{"__proto__": 5}') as Record<string, unknown>
		expect(field(parsed, '__proto__')).to.equal(5)
	})

	it('itemOf returns the object at a valid position and an empty object otherwise', () => {
		const list: unknown[] = [{ a: 1 }, 'text', { b: 2 }]
		expect(itemOf(list, 0)).to.deep.equal({ a: 1 })
		expect(itemOf(list, 2)).to.deep.equal({ b: 2 })
		expect(itemOf(list, 1)).to.deep.equal({})
		expect(itemOf(list, 3)).to.deep.equal({})
		// negative → at() would count from the end
		expect(itemOf(list, -1)).to.deep.equal({})
		// string index → at() would coerce it
		expect(itemOf(list, '0')).to.deep.equal({})
		expect(itemOf(list, undefined)).to.deep.equal({})
		expect(itemOf(list, 1e300)).to.deep.equal({})
		// fraction → at() would truncate 1.5 to 1 and 2.9 to 2, reader read neither
		expect(itemOf(list, 1.5)).to.deep.equal({})
		expect(itemOf(list, 0.5)).to.deep.equal({})
		for (const index of [NaN, Infinity, -Infinity, null, true, [0], {}]) {
			expect(itemOf(list, index), String(index)).to.deep.equal({})
		}
	})

	it('childOf returns the child object or an empty one', () => {
		expect(childOf({ a: { b: 1 } }, 'a')).to.deep.equal({ b: 1 })
		expect(childOf({ a: [1] }, 'a')).to.deep.equal({})
		expect(childOf({ a: 5 }, 'a')).to.deep.equal({})
		expect(childOf({}, 'a')).to.deep.equal({})
	})
})
