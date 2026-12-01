/**
 * reEncode limits: default pixel limit + limiter (≤ min(4, cores) at once, line of `maxWaiting`).
 *
 * Audit A-36: solid 16383×16383 PNG under 4 MB took 2.6 GB RAM, 4 at once took 10 GB. Real `sharp`, solid-colour PNG
 * fixtures (tiny files, cheap to write). Limiter observed through `readFile`: first step of a turn, parked by `holdReads`.
 */
import { reEncode } from '@private/files/reEncode.mjs'
import { expect } from 'chai'
import { copyFileSync, existsSync, mkdtempSync, promises as fsp, rmSync, writeFileSync } from 'fs'
import os, { availableParallelism } from 'os'
import path from 'path'
import sharp from 'sharp'
import sinon from 'sinon'

import { holdReads } from '../../helpers/holdReads.mjs'

const solid = (width: number, height: number) =>
	sharp({ create: { width, height, channels: 3, background: { r: 200, g: 30, b: 30 } } }).png()

// default limit = 8192 × 6144 = 50 331 648. 1 row more → 8192 px over
const DEFAULT_LIMIT = 50_331_648
const AT_LIMIT = { width: 8192, height: 6144 }
const OVER_LIMIT = { width: 8192, height: 6145 }
const OVER_PIXELS = OVER_LIMIT.width * OVER_LIMIT.height

const tick = async () => {
	await new Promise((resolve) => setImmediate(resolve))
}

describe('reEncode — limits', () => {
	let dir: string

	beforeEach(() => {
		dir = mkdtempSync(path.join(os.tmpdir(), 'reencode-limits-'))
	})

	afterEach(() => {
		sinon.restore()
		rmSync(dir, { recursive: true, force: true })
	})

	describe('default pixel limit', () => {
		let atLimit: string
		let overLimit: string

		before(async function () {
			// 2 solid PNGs of 50 M pixels: ~0.5 s each
			this.timeout(60000)
			const fixtures = mkdtempSync(path.join(os.tmpdir(), 'reencode-fixtures-'))
			atLimit = path.join(fixtures, 'at.png')
			overLimit = path.join(fixtures, 'over.png')
			await solid(AT_LIMIT.width, AT_LIMIT.height).toFile(atLimit)
			await solid(OVER_LIMIT.width, OVER_LIMIT.height).toFile(overLimit)
		})

		after(() => {
			rmSync(path.dirname(atLimit), { recursive: true, force: true })
		})

		// copy → each spec may unlink its own source
		const copyOf = (fixture: string, name: string) => {
			const copy = path.join(dir, name)
			copyFileSync(fixture, copy)
			return copy
		}

		it('SECURITY: an image over 50 331 648 pixels is refused with no option given, no output, source kept', async () => {
			const src = copyOf(overLimit, 'over.png')
			expect(OVER_PIXELS).to.equal(DEFAULT_LIMIT + 8192)

			let err: unknown
			try {
				await reEncode(src, 'webp')
			} catch (e) {
				err = e
			}

			expect((err as Error).message).to.equal('Error processing the image')
			expect(existsSync(path.join(dir, 'over.webp'))).to.equal(false)
			expect(existsSync(src)).to.equal(true)
		})

		it('an image of exactly 50 331 648 pixels (8192 × 6144) passes with no option given', async () => {
			const src = copyOf(atLimit, 'at.png')
			expect(AT_LIMIT.width * AT_LIMIT.height).to.equal(DEFAULT_LIMIT)

			const out = await reEncode(src, 'jpeg', 50)

			expect(out).to.equal(path.join(dir, 'at.jpeg'))
			expect(existsSync(out)).to.equal(true)
		})

		it('an explicit maxPixels above the default is honoured', async () => {
			const src = copyOf(overLimit, 'over.png')

			const out = await reEncode(src, 'jpeg', 50, { maxPixels: OVER_PIXELS })

			expect(existsSync(out)).to.equal(true)
		})

		it('an explicit maxPixels below the default still refuses', async () => {
			const src = copyOf(atLimit, 'at.png')

			let err: unknown
			try {
				await reEncode(src, 'jpeg', 50, { maxPixels: DEFAULT_LIMIT - 1 })
			} catch (e) {
				err = e
			}

			expect((err as Error).message).to.equal('Error processing the image')
			expect(existsSync(src)).to.equal(true)
		})
	})

	describe('limiter', () => {
		const places = Math.min(4, availableParallelism())
		let release: () => void
		let started: string[]

		// n tiny PNGs, each its own file: calls running at once never meet on one path
		const sources = async (count: number) => {
			const files: string[] = []
			for (let at = 0; at < count; at++) {
				const file = path.join(dir, `${at}.png`)
				await solid(8, 8).toFile(file)
				files.push(file)
			}
			return files
		}

		beforeEach(() => {
			;({ release, started } = holdReads())
		})

		afterEach(() => {
			release()
		})

		it('SECURITY: runs at most four images at once, one per core on a smaller machine, the rest wait', async () => {
			const files = await sources(places + 8)

			const runs = files.map((file) => reEncode(file, 'jpeg'))
			await tick()
			expect(started).to.have.lengthOf(places)

			release()
			await Promise.all(runs)

			expect(started).to.have.lengthOf(places + 8)
			expect(files.map((file) => existsSync(file.replace('.png', '.jpeg')))).to.not.include(false)
		})

		it('SECURITY: refuses at once a call that finds maxWaiting calls already waiting, the source is kept', async () => {
			const files = await sources(places + 2)

			const runs = files.map((file) => reEncode(file, 'jpeg', 100, { maxWaiting: 1 }))
			await tick()
			release()
			const settled = await Promise.allSettled(runs)

			expect(settled.map((run) => run.status)).to.deep.equal([...Array<string>(places + 1).fill('fulfilled'), 'rejected'])
			expect(settled.at(-1)).to.have.nested.property('reason.message', 'Too many images are waiting to be re-encoded')
			// refused call never read, never wrote, never unlinked
			expect(started).to.have.lengthOf(places + 1)
			expect(existsSync(files.at(-1) as string)).to.equal(true)
			expect(existsSync((files.at(-1) as string).replace('.png', '.jpeg'))).to.equal(false)
		})

		it('SECURITY: with no maxWaiting the line holds 100 waiting calls and the next one is refused', async () => {
			const files = await sources(places + 101)

			const runs = files.map((file) => reEncode(file, 'jpeg'))
			await tick()
			release()
			const settled = await Promise.allSettled(runs)

			expect(settled.filter((run) => run.status === 'rejected')).to.have.lengthOf(1)
			expect(settled.at(-1)).to.have.nested.property('reason.message', 'Too many images are waiting to be re-encoded')
			expect(started).to.have.lengthOf(places + 100)
		})

		it('a call that fails gives its place back: the calls waiting behind it still run', async () => {
			const [good] = await sources(1)
			const broken = path.join(dir, 'broken.png')
			writeFileSync(broken, 'not an image')
			const files = [...Array<string>(places).fill(broken), good as string]

			const runs = files.map((file) => reEncode(file, 'jpeg'))
			await tick()
			release()
			const settled = await Promise.allSettled(runs)

			expect(settled.map((run) => run.status)).to.deep.equal([...Array<string>(places).fill('rejected'), 'fulfilled'])
			expect(existsSync((good as string).replace('.png', '.jpeg'))).to.equal(true)
		})
	})

	// Why this spec exists: the specs above park calls at `readFile`. That proves who got a turn, not that the turn covers decode
	// + write. A limiter around `readFile` only would keep all of them green while decodes run unbounded again (A-36). This one
	// watches `sharp` itself.
	describe('limiter — real decode stage', () => {
		const places = Math.min(4, availableParallelism())
		const CALLS = 12
		let noise: Buffer

		before(async function () {
			// 2000 × 2000 gaussian noise: ~12 MB, PNG cannot shrink it → decode + write long enough to outlast the poll
			this.timeout(60000)
			noise = await sharp({
				create: {
					width: 2000,
					height: 2000,
					channels: 3,
					background: { r: 128, g: 128, b: 128 },
					noise: { type: 'gaussian', mean: 128, sigma: 60 }
				}
			})
				.png()
				.toBuffer()
		})

		// Bounds only, no timing dependence: poll late or never → bounds still hold. 3 choices, each one on purpose:
		// 1. `readFile` stub, instant → no call waits on the libuv pool for its bytes. Limiter around `readFile` only → all CALLS
		//    reach `sharp` in 1 tick → `queue` reads 8 or more, spec red. Checked by hand on `dist/private/files/reEncode.mjs`.
		// 2. `queue` and `process` bounded each on its own: `sharp.counters()` reads them with 2 loads, a worker moving 1 task
		//    from queue to process between the loads counts it twice → sum can read places + 1 on correct code. Each alone cannot.
		// 3. No lower bound: a poll that sees nothing must not fail the spec.
		// Limiter size not pinned here (size 8 passes: `process` caps at the libuv pool, 4) → the `started` count above pins it.
		// `queue` = handed to `sharp`, no thread yet. `process` = on a thread.
		it('SECURITY: sharp never works on more than min(4, cores) images at once, decode and write included', async () => {
			// placeholder sources: bytes come from the stub, `reEncode` still unlinks the source after writing
			const files = Array.from({ length: CALLS }, (_, at) => {
				const file = path.join(dir, `${at}.png`)
				writeFileSync(file, 'placeholder')
				return file
			})
			sinon.stub(fsp, 'readFile').resolves(noise as never)
			let peakQueue = 0
			let peakProcess = 0
			let running = true
			const poll = (async () => {
				while (running) {
					const counters = sharp.counters()
					peakQueue = Math.max(peakQueue, counters.queue)
					peakProcess = Math.max(peakProcess, counters.process)
					await new Promise((resolve) => setTimeout(resolve, 1))
				}
			})()

			try {
				await Promise.all(files.map((file) => reEncode(file, 'jpeg')))
			} finally {
				running = false
				await poll
			}

			expect(peakQueue).to.be.at.most(places)
			expect(peakProcess).to.be.at.most(places)
			expect(files.map((file) => existsSync(file.replace('.png', '.jpeg')))).to.not.include(false)
		})
	})
})
