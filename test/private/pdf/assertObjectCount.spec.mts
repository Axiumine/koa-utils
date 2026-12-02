// assertObjectCount: limit = floor 10 000 + 1 object per 4 bytes of file, never above 500 000. Edges checked both sides.
import { assertObjectCount } from '@private/pdf/assertObjectCount.mjs'
import { expect } from 'chai'

describe('assertObjectCount', () => {
	const MESSAGE = 'The PDF declares too many objects'

	const refuses = (declared: number, size: number) => {
		expect(() => {
			assertObjectCount(declared, size)
		}).to.throw(Error, MESSAGE)
	}

	const accepts = (declared: number, size: number) => {
		expect(() => {
			assertObjectCount(declared, size)
		}).to.not.throw()
	}

	it('lets a file with no bytes to its name declare 10 000 objects, and refuses one more', () => {
		accepts(10_000, 0)
		refuses(10_001, 0)
	})

	it('lets each 4 bytes of the file declare one object more', () => {
		accepts(10_001, 4)
		refuses(10_002, 4)
		accepts(10_250, 1000)
		refuses(10_251, 1000)
		accepts(260_000, 1_000_000)
		refuses(260_001, 1_000_000)
	})

	it('counts a part of 4 bytes for nothing', () => {
		accepts(10_001, 7)
		refuses(10_002, 7)
	})

	it('never lets a file declare more than 500 000 objects, whatever its size', () => {
		accepts(500_000, 10_000_000)
		refuses(500_001, 10_000_000)
		accepts(500_000, 2_000_000)
		refuses(500_001, 2_000_000)
	})

	// real file: ≤ ~1 obj per 70 bytes → 5 MiB and 100 KiB sit far below
	it('lets the files of the world pass', () => {
		accepts(71_000, 5 * 1024 * 1024)
		accepts(1_400, 100 * 1024)
	})

	it('refuses 8 million objects declared by a file of 31 KB', () => {
		refuses(8_000_000, 31_467)
	})
})
