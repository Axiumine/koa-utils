// limitWasmMemory: budget = 128 MiB + 32 B per file byte + 1 KiB per allowed object + 256 B per allowed value, 512 MiB at most, all growths summed. Page = 64 KiB.
import { limitWasmMemory } from '@private/pdf/limitWasmMemory.mjs'
import { expect } from 'chai'
import sinon from 'sinon'

// no DOM lib in tsconfig → describe wasm API by hand
interface IMemory {
	readonly buffer: ArrayBuffer
	grow(delta: number): number
}
const wasm = (globalThis as unknown as { WebAssembly: { Memory: { new (descriptor: { initial: number }): IMemory; prototype: IMemory } } })
	.WebAssembly

const PAGE = 65_536
const MIB = 1024 * 1024
const MESSAGE = 'The memory of the WebAssembly module may not grow any further'

// budget written out again, from the numbers of the docs, not imported → a change of one number show here
const budget = (size: number) =>
	Math.min(
		512 * MIB,
		128 * MIB + 32 * size + 1024 * Math.min(500_000, 10_000 + size / 4) + 256 * Math.min(4_000_000, 500_000 + 4 * size)
	)
// whole pages that fit
const pagesFor = (size: number) => Math.floor(budget(size) / PAGE)

describe('limitWasmMemory', () => {
	let released: (() => void)[]

	// every limit released after spec → prototype never stay patched for other specs
	const limit = (size: number) => {
		const current = limitWasmMemory(size)
		released.push(current.release)
		return current
	}

	beforeEach(() => {
		released = []
	})

	afterEach(() => {
		for (const release of released.reverse()) release()
		sinon.restore()
	})

	it('lets the memory grow by the budget of a file with no bytes, and refuses one page more', () => {
		const memory = new wasm.Memory({ initial: 0 })
		const current = limit(0)

		// 128 MiB + 10 000 objects x 1 KiB + 500 000 values x 256 B = 4157 pages
		expect(pagesFor(0)).to.equal(4157)
		expect(memory.grow(pagesFor(0))).to.equal(0)
		expect(memory.buffer.byteLength).to.equal(pagesFor(0) * PAGE)
		expect(current.exceeded()).to.equal(false)
		expect(() => memory.grow(1)).to.throw(RangeError, MESSAGE)
		expect(current.exceeded()).to.equal(true)
		expect(memory.buffer.byteLength).to.equal(pagesFor(0) * PAGE)
	})

	it('refuses a growth of more than the budget in one step, and leaves the memory as it was', () => {
		const memory = new wasm.Memory({ initial: 1 })
		const current = limit(0)

		expect(() => memory.grow(pagesFor(0) + 1)).to.throw(RangeError)

		expect(current.exceeded()).to.equal(true)
		expect(memory.buffer.byteLength).to.equal(PAGE)
	})

	it('counts the growth since the limit was set, not the size the memory already has', () => {
		const memory = new wasm.Memory({ initial: 5 })
		limit(0)

		expect(memory.grow(pagesFor(0))).to.equal(5)
	})

	it('adds up every growth', () => {
		const memory = new wasm.Memory({ initial: 0 })
		const current = limit(0)

		expect(memory.grow(1000)).to.equal(0)
		expect(memory.grow(pagesFor(0) - 1000)).to.equal(1000)
		expect(() => memory.grow(1)).to.throw(RangeError)
		expect(current.exceeded()).to.equal(true)
	})

	it('adds up the growth of every memory', () => {
		const first = new wasm.Memory({ initial: 0 })
		const second = new wasm.Memory({ initial: 0 })
		limit(0)

		first.grow(pagesFor(0))

		expect(() => second.grow(1)).to.throw(RangeError)
	})

	it('does not count a refused growth: a smaller one still fits afterwards', () => {
		const memory = new wasm.Memory({ initial: 0 })
		const current = limit(0)

		expect(() => memory.grow(pagesFor(0) + 1)).to.throw(RangeError)

		expect(memory.grow(pagesFor(0))).to.equal(0)
		expect(current.exceeded()).to.equal(true)
	})

	// no memory really grown: the method under the limit is a stub → the sums are tested at sizes of gigabytes
	describe('the budget at each size of file', () => {
		const sizes: [string, number][] = [
			['no bytes', 0],
			['1 byte', 1],
			// budget = 4183 whole pages exactly → growth that end exactly on budget must pass (`>` not `>=`)
			['1280 bytes: a budget of a whole number of pages', 1280],
			['10 000 bytes: no cap reached', 10_000],
			['100 000 bytes', 100_000],
			// sum = 534 857 728 B, ceiling = 536 870 912 B → sum decides
			['200 000 bytes: the sum is just under the ceiling', 200_000],
			// sum = 537 481 728 B → ceiling decides
			['202 000 bytes: the sum is just over the ceiling', 202_000],
			['a file whose values reach their cap and objects do not', 1_000_000],
			['a file whose objects reach their cap too', 2_000_000],
			['5 MiB, the default upload size', 5 * MIB],
			['100 MB', 100_000_000]
		]
		for (const [name, size] of sizes) {
			it(`lets the budget through and refuses one page more: ${name}`, () => {
				const stub = sinon.stub(wasm.Memory.prototype, 'grow').returns(0)
				const memory = new wasm.Memory({ initial: 0 })
				const current = limit(size)

				memory.grow(pagesFor(size))

				expect(current.exceeded()).to.equal(false)
				expect(() => memory.grow(1)).to.throw(RangeError, MESSAGE)
				expect(current.exceeded()).to.equal(true)
				expect(stub.callCount).to.equal(1)
			})
		}

		it('is a whole number of pages for 1280 bytes, which is what the edge spec above needs', () => {
			expect(budget(1280) % PAGE).to.equal(0)
			expect(pagesFor(1280)).to.equal(4183)
		})

		it('is 128 MiB, 10 MB of objects and 128 MB of values for a file with no bytes', () => {
			expect(budget(0)).to.equal(128 * MIB + 10_240_000 + 128_000_000)
		})

		it('is the sum of its parts below the ceiling: 534 857 728 bytes for 200 000 bytes', () => {
			expect(budget(200_000)).to.equal(128 * MIB + 32 * 200_000 + 1024 * 60_000 + 256 * 1_300_000)
			expect(budget(200_000)).to.equal(534_857_728)
		})

		// padding raises the sum, never the ceiling: 1 MiB of random bytes added to a hostile file buys it nothing.
		// Run through limitWasmMemory, not the helpers above → ceiling removed from src = red here
		it('SECURITY: lets 8192 pages, 512 MiB, and not one more through for every size above 201 530 bytes, whatever padding the file carries', () => {
			sinon.stub(wasm.Memory.prototype, 'grow').returns(0)
			for (const size of [202_000, MIB, 5 * MIB, 100_000_000, 2 ** 32]) {
				const memory = new wasm.Memory({ initial: 0 })
				const current = limit(size)

				memory.grow(8192)

				expect(current.exceeded()).to.equal(false)
				expect(() => memory.grow(1)).to.throw(RangeError, MESSAGE)
				expect(current.exceeded()).to.equal(true)
				current.release()
			}
		})

		it('SECURITY: refuses 8193 pages in one step for a file of 2 ** 32 bytes', () => {
			sinon.stub(wasm.Memory.prototype, 'grow').returns(0)
			const memory = new wasm.Memory({ initial: 0 })
			limit(2 ** 32)

			expect(() => memory.grow(8193)).to.throw(RangeError, MESSAGE)
		})

		it('is 512 MiB for every size above 201 530 bytes in the helper too, which the specs above lean on', () => {
			for (const size of [202_000, MIB, 5 * MIB, 100_000_000, 2 ** 32]) {
				expect(budget(size)).to.equal(512 * MIB)
				expect(pagesFor(size)).to.equal(8192)
			}
		})

		it('refuses a growth that takes the sum over the budget, whatever it grew before', () => {
			sinon.stub(wasm.Memory.prototype, 'grow').returns(0)
			const memory = new wasm.Memory({ initial: 0 })
			limit(1_000_000)

			memory.grow(pagesFor(1_000_000) - 10)
			memory.grow(10)

			expect(() => memory.grow(1)).to.throw(RangeError)
		})
	})

	it('takes its own method off the prototype when released, and puts it back as it found it', () => {
		const before = wasm.Memory.prototype.grow
		const memory = new wasm.Memory({ initial: 0 })
		const current = limitWasmMemory(0)

		expect(wasm.Memory.prototype.grow).to.not.equal(before)

		current.release()

		expect(wasm.Memory.prototype.grow).to.equal(before)
		expect(memory.grow(pagesFor(0) + 1)).to.equal(0)
	})

	it('puts the earlier method back when two limits are released in the reverse order', () => {
		const before = wasm.Memory.prototype.grow
		const outer = limitWasmMemory(0)
		const inner = limitWasmMemory(0)

		inner.release()
		outer.release()

		expect(wasm.Memory.prototype.grow).to.equal(before)
	})

	it('an inner limit stays in force inside an outer one', () => {
		const memory = new wasm.Memory({ initial: 0 })
		const outer = limit(10 * MIB)
		const inner = limit(0)

		expect(() => memory.grow(pagesFor(0) + 1)).to.throw(RangeError)

		expect(inner.exceeded()).to.equal(true)
		expect(outer.exceeded()).to.equal(false)
	})

	// `--frozen-intrinsics` make `WebAssembly` read only → a property that is not writable gives the same failure
	describe('when the method cannot be replaced', () => {
		const descriptor = Object.getOwnPropertyDescriptor(wasm.Memory.prototype, 'grow') as PropertyDescriptor

		beforeEach(() => {
			Object.defineProperty(wasm.Memory.prototype, 'grow', { ...descriptor, writable: false })
		})

		afterEach(() => {
			Object.defineProperty(wasm.Memory.prototype, 'grow', descriptor)
		})

		it('SECURITY: refuses to go on without a limit, and says why, with the failure as its cause', () => {
			let failure: unknown
			try {
				limitWasmMemory(0)
			} catch (error) {
				failure = error
			}

			expect(failure).to.be.instanceOf(Error)
			expect((failure as Error).message).to.equal(
				'The memory limit of the PDF re-encode cannot be set: WebAssembly.Memory.prototype.grow is read only'
			)
			expect((failure as Error).cause).to.be.instanceOf(TypeError)
		})

		it('leaves the method as it was', () => {
			expect(() => limitWasmMemory(0)).to.throw(Error)

			expect(wasm.Memory.prototype.grow).to.equal(descriptor.value)
		})
	})
})
