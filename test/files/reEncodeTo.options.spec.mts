/**
 * reEncodeToJpeg / reEncodeToPng / reEncodeToWebp: third arg `{ maxPixels, maxWaiting, timeout, maxOutputBytes }`.
 *
 * Audit A-36: public fns had no pixel option → sharp limit (268 M) applied. Now default 50 331 648 (8192 × 6144) + option,
 * same keys as `uploadTempImage`. Real `sharp`, same 40×20 fixture for the 3 fns. Default limit pinned per fn on 2 solid PNGs:
 * exactly at limit, 1 row over.
 */
import { expect } from 'chai'
import { copyFileSync, existsSync, mkdtempSync, promises as fsp, rmSync, statSync } from 'node:fs'
import os, { availableParallelism } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import sinon from 'sinon'

import { reEncodeToJpeg } from '../../dist/files/reEncodeToJpeg.mjs'
import { reEncodeToPng } from '../../dist/files/reEncodeToPng.mjs'
import { reEncodeToWebp } from '../../dist/files/reEncodeToWebp.mjs'
import { holdReads, until } from '../helpers/holdReads.mjs'

const WIDTH = 40
const HEIGHT = 20
// default limit = 8192 × 6144. Over = 1 row more
const AT_LIMIT = { width: 8192, height: 6144 }
const OVER_LIMIT = { width: 8192, height: 6145 }

const cases = [
	{ name: 'reEncodeToJpeg', run: reEncodeToJpeg, ext: 'jpeg' },
	{ name: 'reEncodeToPng', run: reEncodeToPng, ext: 'png' },
	{ name: 'reEncodeToWebp', run: reEncodeToWebp, ext: 'webp' }
] as const

describe('reEncodeTo* — options', () => {
	let dir: string
	let source: string
	let fixtures: string
	let release = () => {}

	const failure = async (run: Promise<unknown>) => {
		try {
			await run
		} catch (e) {
			return e as Error
		}
		return expect.fail('expected a rejection')
	}

	before(async function () {
		// 2 solid PNGs of 50 M pixels, tiny files: built once, copied per spec
		this.timeout(60000)
		fixtures = mkdtempSync(path.join(os.tmpdir(), 'reencode-to-fixtures-'))
		for (const [name, { width, height }] of [['at', AT_LIMIT], ['over', OVER_LIMIT]] as const) {
			await sharp({ create: { width, height, channels: 3, background: { r: 200, g: 30, b: 30 } } })
				.png()
				.toFile(path.join(fixtures, `${name}.png`))
		}
	})

	after(() => {
		rmSync(fixtures, { recursive: true, force: true })
	})

	beforeEach(async () => {
		dir = mkdtempSync(path.join(os.tmpdir(), 'reencode-to-'))
		// .gif name, PNG bytes → target ext always differs from source ext, source unlink observable for every fn
		source = path.join(dir, 'src.gif')
		await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: { r: 10, g: 120, b: 200 } } })
			.png()
			.toFile(source)
	})

	afterEach(() => {
		release()
		sinon.restore()
		rmSync(dir, { recursive: true, force: true })
	})

	for (const { name, run, ext } of cases) {
		describe(name, () => {
			const output = () => path.join(dir, `src.${ext}`)

			it('without options: re-encodes, removes the source, resolves the new path', async () => {
				expect(await run(source)).to.equal(output())

				expect(existsSync(output())).to.equal(true)
				expect(existsSync(source)).to.equal(false)
			})

			it('maxPixels: the exact pixel count passes, quality stays the 2nd argument', async () => {
				expect(await run(source, 80, { maxPixels: WIDTH * HEIGHT })).to.equal(output())

				expect(existsSync(output())).to.equal(true)
			})

			it('SECURITY: maxPixels: one pixel over is refused, no output, source kept', async () => {
				const err = await failure(run(source, 100, { maxPixels: WIDTH * HEIGHT - 1 }))

				expect(err.message).to.equal('Error processing the image')
				expect(existsSync(output())).to.equal(false)
				expect(existsSync(source)).to.equal(true)
			})

			// .gif name, PNG bytes → output path differs from source for every fn, so "no output" is observable
			const bigCopy = (fixture: 'at' | 'over') => {
				const copy = path.join(dir, 'big.gif')
				copyFileSync(path.join(fixtures, `${fixture}.png`), copy)
				return copy
			}

			it('SECURITY: no options: an image over 50 331 648 pixels is refused, no output, source kept', async () => {
				const big = bigCopy('over')

				const err = await failure(run(big))

				expect(err.message).to.equal('Error processing the image')
				expect(existsSync(path.join(dir, `big.${ext}`))).to.equal(false)
				expect(existsSync(big)).to.equal(true)
			})

			it('no options: an image of exactly 50 331 648 pixels (8192 × 6144) passes', async () => {
				const big = bigCopy('at')

				expect(await run(big)).to.equal(path.join(dir, `big.${ext}`))

				expect(existsSync(path.join(dir, `big.${ext}`))).to.equal(true)
				expect(existsSync(big)).to.equal(false)
			})

			it('an explicit maxPixels above the default is honoured', async () => {
				const big = bigCopy('over')

				expect(await run(big, 100, { maxPixels: OVER_LIMIT.width * OVER_LIMIT.height })).to.equal(path.join(dir, `big.${ext}`))
			})

			const wrong = [
				{ options: { maxPixels: 0 }, message: `Invalid maxPixels: expected a whole number from 1 to ${Number.MAX_SAFE_INTEGER}` },
				{ options: { maxPixels: Number.NaN }, label: '{"maxPixels":NaN}', message: `Invalid maxPixels: expected a whole number from 1 to ${Number.MAX_SAFE_INTEGER}` },
				{ options: { maxWaiting: 0 }, message: `Invalid maxWaiting: expected a whole number from 1 to ${Number.MAX_SAFE_INTEGER}` },
				{ options: { maxPixel: 10 }, message: 'Unknown key in options: maxPixel' },
				{ options: { webpLossless: false }, message: 'Unknown key in options: webpLossless' },
				{ options: { mode: 0o600 }, message: 'Unknown key in options: mode' },
				{ options: { timeOut: 5000 }, message: 'Unknown key in options: timeOut' },
				{ options: { maxOutputByte: 5 }, message: 'Unknown key in options: maxOutputByte' },
				{ options: { timeout: 0 }, message: 'Invalid timeout: expected a whole number from 1 to 3600000' },
				{ options: { timeout: 3_600_001 }, message: 'Invalid timeout: expected a whole number from 1 to 3600000' },
				{ options: { timeout: 1.5 }, message: 'Invalid timeout: expected a whole number from 1 to 3600000' },
				{
					options: { maxOutputBytes: 0 },
					message: `Invalid maxOutputBytes: expected a whole number from 1 to ${Number.MAX_SAFE_INTEGER}`
				},
				{ options: null, message: 'Invalid options: expected an object' }
			]

			for (const { options, message, label = JSON.stringify(options) } of wrong) {
				it(`${label} → TypeError before the file is read or touched`, async () => {
					const read = sinon.spy(fsp, 'readFile')

					const err = await failure(run(source, 100, options as never))

					expect(err).to.be.instanceOf(TypeError)
					expect(err.message).to.equal(message)
					expect(read.called).to.equal(false)
					expect(existsSync(source)).to.equal(true)
				})
			}

			// public fn hand options on to reEncode untouched: sharp sees the timeout in whole seconds, rounded up
			it('timeout: handed to sharp in whole seconds, default 120 s', async () => {
				const spy = sinon.spy(Object.getPrototypeOf(sharp()) as { timeout: unknown }, 'timeout' as never)
				const second = path.join(dir, 'second.gif')
				copyFileSync(source, second)

				await run(source, 80, { timeout: 2500 })
				await run(second)

				expect(spy.args).to.deep.equal([[{ seconds: 3 }], [{ seconds: 120 }]])
			})

			it('maxOutputBytes: a result of exactly the cap passes, one byte under is refused, no output, source kept', async () => {
				// source made again after each run: run removes it. 1st run = size of result
				const makeSource = () =>
					sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: { r: 10, g: 120, b: 200 } } })
						.png()
						.toFile(source)
				await run(source, 100)
				const size = statSync(output()).size
				await makeSource()

				expect(await run(source, 100, { maxOutputBytes: size })).to.equal(output())
				await makeSource()

				const err = await failure(run(source, 100, { maxOutputBytes: size - 1 }))

				expect(err.message).to.equal('Error processing the image')
				expect(existsSync(output())).to.equal(false)
				expect(existsSync(source)).to.equal(true)
			})

			// breaking: `.map(fn)` pass (file, index, array) → array lands in 3rd arg. Before: index = quality, array ignored
			it('array.map(fn) is refused: the array is the options argument, TypeError before the file is touched', async () => {
				const read = sinon.spy(fsp, 'readFile')

				// @ts-expect-error spec pins the compile-time half of the break: TS2345, array is no IReEncodeLimits
				const [settled] = await Promise.allSettled([source].map(run))

				expect(settled?.status).to.equal('rejected')
				const reason = (settled as PromiseRejectedResult).reason as Error
				expect(reason).to.be.instanceOf(TypeError)
				expect(reason.message).to.equal('Unknown key in options: 0')
				expect(read.called).to.equal(false)
				expect(existsSync(source)).to.equal(true)
			})

			it('the replacement array.map((file) => fn(file)) re-encodes', async () => {
				expect(await Promise.all([source].map((file) => run(file)))).to.deep.equal([output()])

				expect(existsSync(output())).to.equal(true)
			})

			// all places parked → maxWaiting of this call is what refuses the next one
			it('SECURITY: maxWaiting: a call that finds the line full is refused at once, the source is kept', async () => {
				const places = Math.min(4, availableParallelism())
				const reads = holdReads()
				release = reads.release
				// 1 file per call: parked calls never meet on one path
				const copies = Array.from({ length: places + 2 }, (_, at) => {
					const copy = path.join(dir, `copy${at}.gif`)
					copyFileSync(source, copy)
					return copy
				})
				const refusedFile = copies.at(-1) as string

				let refused: Error | undefined
				const runs = copies.map((copy, at) =>
					run(copy, 100, { maxWaiting: 1 }).catch((e: Error) => {
						// only the last call may be refused
						expect(at).to.equal(copies.length - 1)
						refused = e
					})
				)
				// a limiter that never refuses fails here, after 5 s, not at the mocha timeout
				await until(() => refused !== undefined)
				release()
				await Promise.all(runs)

				expect(refused?.message).to.equal('Too many images are waiting to be re-encoded')
				expect(reads.started).to.not.include(refusedFile)
				expect(existsSync(refusedFile)).to.equal(true)
				expect(existsSync(path.join(dir, `copy${places + 1}.${ext}`))).to.equal(false)
			})
		})
	}
})
