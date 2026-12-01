// maxValues: 500 000 + 4 per byte of file, never above 4 000 000.
import { maxValues } from '@private/pdf/maxValues.mjs'
import { expect } from 'chai'

describe('maxValues', () => {
	it('gives 500 000 values to a file with no bytes', () => {
		expect(maxValues(0)).to.equal(500_000)
	})

	it('adds 4 values for each byte of the file', () => {
		expect(maxValues(1)).to.equal(500_004)
		expect(maxValues(1000)).to.equal(504_000)
		expect(maxValues(500_000)).to.equal(2_500_000)
	})

	it('gives never more than 4 000 000, whatever the size', () => {
		expect(maxValues(875_000)).to.equal(4_000_000)
		expect(maxValues(874_999)).to.be.below(4_000_000)
		expect(maxValues(100_000_000)).to.equal(4_000_000)
	})
})
