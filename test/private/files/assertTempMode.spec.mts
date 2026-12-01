import { assertTempMode } from '@private/files/assertTempMode.mjs'
import { expect } from 'chai'

describe('assertTempMode', () => {
	// owner needs read (0o400) AND write (0o200). Group / other bits free. Each accepted row has both owner bits
	for (const mode of [0o600, 0o640, 0o660, 0o666, 0o700, 0o755, 0o777]) {
		it(`accepts ${mode.toString(8)}`, () => {
			expect(() => assertTempMode(mode, 'tempMode')).to.not.throw()
		})
	}

	// one owner bit missing → rejected. Group / other read+write do NOT make up for it
	for (const mode of [0o444, 0o400, 0o200, 0o440, 0o420, 0o044, 0o066, 0o001, 0o004, 0o010, 0o100, 0o500, 0o300]) {
		it(`rejects ${mode.toString(8)}: the owner lacks read or write, TypeError naming the option`, () => {
			expect(() => assertTempMode(mode, 'tempMode')).to.throw(
				TypeError,
				'Invalid tempMode: the owner needs read and write access, so the mode must include 0o600'
			)
		})
	}

	it('the option name in the message is the one given', () => {
		expect(() => assertTempMode(0o444, 'tempMode2')).to.throw(TypeError, 'Invalid tempMode2: the owner needs')
	})

	// everything `assertFileMode` refuses is refused first, with its own message
	// cast: JS caller may pass anything. 0o1777 = sticky bit, not a permission bit
	for (const value of [0, -1, 0o1777, 1.5, Number.NaN, '600' as unknown as number]) {
		it(`rejects ${String(value)} (${typeof value}) as no file mode`, () => {
			expect(() => assertTempMode(value, 'tempMode')).to.throw(TypeError, 'Invalid tempMode: expected a whole number from 1 to 511')
		})
	}
})
