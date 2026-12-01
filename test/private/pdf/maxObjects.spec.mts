// maxObjects: 10 000 + 1 per 4 bytes of file, never above 500 000.
import { maxObjects } from '@private/pdf/maxObjects.mjs'
import { expect } from 'chai'

describe('maxObjects', () => {
	it('gives 10 000 objects to a file with no bytes', () => {
		expect(maxObjects(0)).to.equal(10_000)
	})

	it('adds one object for each 4 bytes of the file, a part of 4 bytes included as a part of an object', () => {
		expect(maxObjects(4)).to.equal(10_001)
		expect(maxObjects(1000)).to.equal(10_250)
		expect(maxObjects(1_000_000)).to.equal(260_000)
		expect(maxObjects(2)).to.equal(10_000.5)
	})

	it('gives never more than 500 000, whatever the size', () => {
		expect(maxObjects(1_960_000)).to.equal(500_000)
		expect(maxObjects(1_959_999)).to.be.below(500_000)
		expect(maxObjects(1e12)).to.equal(500_000)
	})
})
