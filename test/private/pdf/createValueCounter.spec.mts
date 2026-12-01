// createValueCounter: limit = `maxValues` of the file; a call counts its weight, 1 when none. Edges checked both sides.
import { createValueCounter } from '@private/pdf/createValueCounter.mjs'
import { expect } from 'chai'

describe('createValueCounter', () => {
	const MESSAGE = 'The PDF holds too many values'

	// `calls` counted values must pass, 1 more must throw
	const allowsExactly = (size: number, calls: number) => {
		const count = createValueCounter(size)
		for (let at = 0; at < calls; at++) count()
		expect(count).to.throw(Error, MESSAGE)
	}

	it('lets a file with no bytes hold 500 000 values, and refuses one more', () => {
		allowsExactly(0, 500_000)
	})

	it('lets each byte of the file hold 4 values more', () => {
		allowsExactly(1, 500_004)
		allowsExactly(1000, 504_000)
		allowsExactly(500_000, 2_500_000)
	})

	it('never lets a file hold more than 4 000 000 values, whatever its size', () => {
		allowsExactly(875_000, 4_000_000)
		allowsExactly(100_000_000, 4_000_000)
	})

	it('keeps refusing once the limit is passed', () => {
		const count = createValueCounter(0)
		for (let at = 0; at < 500_000; at++) count()

		expect(count).to.throw(Error, MESSAGE)
		expect(count).to.throw(Error, MESSAGE)
	})

	it('counts for each counter alone', () => {
		const first = createValueCounter(0)
		for (let at = 0; at < 500_000; at++) first()

		const second = createValueCounter(0)

		expect(second).to.not.throw()
		expect(first).to.throw(Error, MESSAGE)
	})

	// string read whole → counts its weight, not 1
	describe('with a weight', () => {
		it('counts a call for as many values as its weight says', () => {
			const count = createValueCounter(0)
			count(499_999)

			expect(() => {
				count(1)
			}).to.not.throw()
			expect(count).to.throw(Error, MESSAGE)
		})

		it('refuses at once a weight that is over the limit alone', () => {
			const count = createValueCounter(0)

			expect(() => {
				count(500_001)
			}).to.throw(Error, MESSAGE)
		})

		it('adds up weights and single values', () => {
			const count = createValueCounter(0)
			count(250_000)
			count(250_000 - 1)
			count()

			expect(count).to.throw(Error, MESSAGE)
		})

		it('counts a weight of 0 for nothing', () => {
			const count = createValueCounter(0)
			for (let at = 0; at < 1000; at++) count(0)
			for (let at = 0; at < 500_000; at++) count()

			expect(count).to.throw(Error, MESSAGE)
		})
	})
})
