import { assertFileMode } from '@private/files/assertFileMode.mjs'
import { expect } from 'chai'

describe('assertFileMode', () => {
	// 0o777 = 511 = highest permission bits. 1 = lowest, 0 = nobody reads
	it('accepts 1, 0o600, 0o640 and 0o777', () => {
		for (const mode of [1, 0o600, 0o640, 0o777]) {
			expect(() => assertFileMode(mode, 'mode')).to.not.throw()
		}
	})

	// cast: JS caller may pass anything. 0o1777 = sticky bit, 0o4755 = setuid → not permission bits
	for (const value of [0, -1, 0o1000, 0o4755, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '600' as unknown as number]) {
		it(`rejects ${String(value)} (${typeof value}) with a TypeError naming the option and 1 to 511`, () => {
			expect(() => assertFileMode(value, 'tempMode')).to.throw(TypeError, 'Invalid tempMode: expected a whole number from 1 to 511')
		})
	}
})
