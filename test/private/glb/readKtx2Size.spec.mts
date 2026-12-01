import { detectImageFormat, readImageSize } from '@private/glb/readImageHeader.mjs'
import { expect } from 'chai'

import { makeKtx2 } from '../../helpers/glbFixtures.mjs'

const sizeOf = (bytes: Uint8Array) => {
	const format = detectImageFormat(bytes)
	return format === null ? 'no format' : readImageSize(format, bytes)
}

const viewOf = (bytes: Uint8Array): DataView => new DataView(bytes.buffer)

// zero bytes after dummy level data → ranges of header can reach past it, file still has real size
const room = (ktx: Uint8Array, extra = 1000): Uint8Array => {
	const padded = new Uint8Array(ktx.length + extra)
	padded.set(ktx)
	return padded
}

// level index entry: offset, byteLength, uncompressedByteLength, 8 bytes each from 80 + 24 * level
const setLevel = (ktx: Uint8Array, level: number, field: 'offset' | 'length' | 'inflated', value: bigint): Uint8Array => {
	const at = 80 + level * 24 + { offset: 0, length: 8, inflated: 16 }[field]
	viewOf(ktx).setBigUint64(at, value, true)
	return ktx
}

const BOMB = 1n << 63n
const MAX_U64 = (1n << 64n) - 1n

describe('private/glb/readKtx2Size', () => {
	describe('SECURITY: a level cannot declare more inflated bytes than its texels can hold', () => {
		// viewer inflates level into buffer sized by uncompressedByteLength. Spec: none → equals byteLength, BasisLZ → 0,
		// Zstandard / ZLIB → layout of texels. Bound = 32 bytes (largest vkFormat texel) × texels of level
		it('2^63 and 2^64 - 1 are refused under every scheme, 2048 x 2048 with 32 levels like the audit', () => {
			for (const scheme of [0, 1, 2, 3, 0x1_00_00]) {
				for (const bomb of [BOMB, MAX_U64]) {
					const ktx = setLevel(makeKtx2(2048, 2048, 32, { scheme }), 31, 'inflated', bomb)
					expect(sizeOf(ktx), `scheme ${scheme} ${bomb}`).to.equal(null)
				}
			}
		})

		it('no supercompression: up to byteLength passes, one byte more is refused', () => {
			const withLength = (inflated: bigint): Uint8Array =>
				setLevel(setLevel(room(makeKtx2(8, 8, 1, { scheme: 0 })), 0, 'length', 100n), 0, 'inflated', inflated)
			expect(sizeOf(withLength(99n))).to.deep.equal({ width: 8, height: 8 })
			expect(sizeOf(withLength(100n))).to.deep.equal({ width: 8, height: 8 })
			expect(sizeOf(withLength(101n))).to.equal(null)
		})

		it('no supercompression: the fixture itself (16 bytes, 16 inflated) passes, 17 is refused', () => {
			expect(sizeOf(makeKtx2(8, 8, 1, { scheme: 0 }))).to.deep.equal({ width: 8, height: 8 })
			expect(sizeOf(setLevel(makeKtx2(8, 8, 1, { scheme: 0 }), 0, 'inflated', 17n))).to.equal(null)
		})

		it('BasisLZ: 0 passes, any other value is refused', () => {
			expect(sizeOf(makeKtx2(8, 8, 1, { scheme: 1 }))).to.deep.equal({ width: 8, height: 8 })
			for (const value of [1n, 16n, 2048n, BOMB]) {
				expect(sizeOf(setLevel(makeKtx2(8, 8, 1, { scheme: 1 }), 0, 'inflated', value)), String(value)).to.equal(null)
			}
		})

		it('Zstandard, ZLIB and any other scheme: 32 bytes per texel of the level pass, one more is refused', () => {
			for (const scheme of [2, 3, 4, 0x1_00_00, 0xff_ff_ff_ff]) {
				const ktx = (inflated: bigint): Uint8Array => setLevel(makeKtx2(8, 8, 1, { scheme }), 0, 'inflated', inflated)
				expect(sizeOf(ktx(8n * 8n * 32n)), `scheme ${scheme}`).to.deep.equal({ width: 8, height: 8 })
				expect(sizeOf(ktx(8n * 8n * 32n + 1n)), `scheme ${scheme}`).to.equal(null)
			}
		})

		// [width, height, bound of each level]. Side of level l = floor(side / 2^l), never under 1
		const CHAINS: [number, number, number[]][] = [
			[9, 9, [2592, 512, 128, 32, 32]],
			[8, 2, [512, 128, 64, 32, 32]],
			[2, 8, [512, 128, 64, 32, 32]]
		]
		for (const [width, height, bounds] of CHAINS) {
			it(`${width} x ${height}: the bound of every level follows its own width and height`, () => {
				bounds.forEach((bound, level) => {
					const ktx = (inflated: number): Uint8Array =>
						setLevel(makeKtx2(width, height, bounds.length, { scheme: 2 }), level, 'inflated', BigInt(inflated))
					expect(sizeOf(ktx(bound)), `level ${level} at ${bound}`).to.deep.equal({ width, height })
					expect(sizeOf(ktx(bound + 1)), `level ${level} at ${bound + 1}`).to.equal(null)
				})
			})
		}

		it('every level is checked: the first, a middle one and the last', () => {
			for (const level of [0, 1, 2]) {
				expect(sizeOf(setLevel(makeKtx2(8, 8, 3), level, 'inflated', BOMB)), `level ${level}`).to.equal(null)
			}
			expect(sizeOf(makeKtx2(8, 8, 3))).to.deep.equal({ width: 8, height: 8 })
		})

		it('the entry after the last level is not read', () => {
			// bytes after the index hold level data: a read of one entry too many sees this value
			const ktx = setLevel(room(makeKtx2(8, 8, 1)), 1, 'inflated', BOMB)
			expect(sizeOf(ktx)).to.deep.equal({ width: 8, height: 8 })
		})

		it('levelCount 0 is refused: the specification allows it only for formats that are not block-compressed', () => {
			const ktx = makeKtx2(8, 8, 1)
			viewOf(ktx).setUint32(40, 0, true)
			expect(sizeOf(ktx)).to.equal(null)
		})
	})

	describe('well-formed headers by the specification keep passing', () => {
		// 4 x 4 blocks of 16 bytes (UASTC), full mip chain of side x side, levels as the specification lays out the index
		const chain = (scheme: 0 | 1 | 2, side = 64): Uint8Array => {
			const levels = Math.log2(side) + 1
			const ktx = room(makeKtx2(side, side, levels, { scheme }), 10_000)
			for (let level = 0; level < levels; level++) {
				const blocks = Math.ceil((side >> level) / 4) ** 2
				const bytes = BigInt(blocks * 16)
				// Zstandard: byteLength is the compressed size, smaller than inflated. BasisLZ: inflated 0, any byteLength
				setLevel(ktx, level, 'length', scheme === 0 ? bytes : bytes / 2n)
				setLevel(ktx, level, 'inflated', scheme === 1 ? 0n : bytes)
			}
			return ktx
		}

		it('UASTC without supercompression, byteLength = uncompressedByteLength', () => {
			expect(sizeOf(chain(0))).to.deep.equal({ width: 64, height: 64 })
		})

		it('UASTC with Zstandard, byteLength under uncompressedByteLength', () => {
			expect(sizeOf(chain(2))).to.deep.equal({ width: 64, height: 64 })
		})

		it('ETC1S with BasisLZ, uncompressedByteLength 0, global data inside the file', () => {
			const ktx = chain(1)
			viewOf(ktx).setBigUint64(64, 300n, true)
			viewOf(ktx).setBigUint64(72, 100n, true)
			expect(sizeOf(ktx)).to.deep.equal({ width: 64, height: 64 })
		})
	})

	describe('SECURITY: the other byte ranges of the header end inside the file', () => {
		// [name, where offset sits, where length sits, 64 bit fields]. dfd, kvd 32 bit. sgd 64 bit
		const RANGES: [string, number, number, boolean][] = [
			['data format descriptor', 48, 52, false],
			['key/value data', 56, 60, false],
			['supercompression global data', 64, 72, true]
		]
		for (const [name, offsetAt, lengthAt, wide] of RANGES) {
			describe(name, () => {
				const withRange = (offset: bigint, length: bigint): Uint8Array => {
					const ktx = room(makeKtx2(8, 8, 1))
					const view = viewOf(ktx)
					if (wide) {
						view.setBigUint64(offsetAt, offset, true)
						view.setBigUint64(lengthAt, length, true)
					} else {
						view.setUint32(offsetAt, Number(offset), true)
						view.setUint32(lengthAt, Number(length), true)
					}
					return ktx
				}
				const size = BigInt(room(makeKtx2(8, 8, 1)).length)
				const plain = { width: 8, height: 8 }

				it('absent (0, 0) and empty at the end of the file pass', () => {
					expect(sizeOf(withRange(0n, 0n))).to.deep.equal(plain)
					expect(sizeOf(withRange(size, 0n))).to.deep.equal(plain)
				})

				it('ends on the last byte: passes, one byte more is refused', () => {
					expect(sizeOf(withRange(size - 10n, 10n))).to.deep.equal(plain)
					expect(sizeOf(withRange(size - 9n, 10n))).to.equal(null)
					expect(sizeOf(withRange(size - 10n, 11n))).to.equal(null)
				})

				it('starts past the end of the file, even with length 0: refused', () => {
					expect(sizeOf(withRange(size + 1n, 0n))).to.equal(null)
				})

				it('offset and length that wrap around their own width are refused', () => {
					const top = wide ? MAX_U64 : 0xff_ff_ff_ffn
					expect(sizeOf(withRange(top, 2n))).to.equal(null)
					expect(sizeOf(withRange(top, top))).to.equal(null)
				})
			})
		}
	})
})
