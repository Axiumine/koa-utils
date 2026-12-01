/**
 * reEncode options: `timeout`, `maxOutputBytes`, `mode`.
 *
 * Real `sharp`. `timeout` seconds observed through a spy on the prototype of a pipeline (plain mutable object, not the sealed
 * `sharp` namespace) + 1 real run where sharp itself stops the work. `mode` observed through `statSync` under a fixed umask.
 */
import { reEncode } from '@private/files/reEncode.mjs'
import { expect } from 'chai'
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdtempSync,
	promises as fsp,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync
} from 'fs'
import os from 'os'
import path from 'path'
import sharp from 'sharp'
import sinon from 'sinon'

import { ISentryProbe, startSentryProbe } from '../../helpers/sentryProbeS2.mjs'

const SIDE = 48

const noise = (width: number, height: number) =>
	sharp({
		create: { width, height, channels: 3, background: { r: 128, g: 128, b: 128 }, noise: { type: 'gaussian', mean: 128, sigma: 60 } }
	})

const permissionBits = (file: string) => statSync(file).mode & 0o777

describe('reEncode — options', () => {
	let dir: string
	let src: string
	let probe: ISentryProbe

	beforeEach(async () => {
		dir = mkdtempSync(path.join(os.tmpdir(), 'reencode.options.'))
		src = path.join(dir, 'src.png')
		await noise(SIDE, SIDE).png().toFile(src)
		probe = await startSentryProbe()
	})

	afterEach(async () => {
		await probe.stop()
		sinon.restore()
		rmSync(dir, { recursive: true, force: true })
	})

	const failure = async (run: Promise<unknown>) => {
		try {
			await run
		} catch (e) {
			return e as Error
		}
		return expect.fail('expected a rejection')
	}

	describe('timeout', () => {
		const spyTimeout = () => sinon.spy(Object.getPrototypeOf(sharp()) as { timeout: unknown }, 'timeout' as never)

		it('SECURITY: no option given → 120 s, never no limit', async () => {
			const spy = spyTimeout()

			await reEncode(src, 'webp')

			expect(spy.args).to.deep.equal([[{ seconds: 120 }]])
		})

		it('an explicit timeout is handed to sharp in whole seconds, rounded up', async () => {
			const spy = spyTimeout()

			await reEncode(src, 'jpeg', 50, { timeout: 4500 })

			expect(spy.args).to.deep.equal([[{ seconds: 5 }]])
		})

		it('an explicit undefined is the default', async () => {
			const spy = spyTimeout()

			await reEncode(src, 'jpeg', 50, { timeout: undefined })

			expect(spy.args).to.deep.equal([[{ seconds: 120 }]])
		})

		// Real stop, no mock: sharp must end the encode itself (no Promise.race → work would run on, place never free). Noise of
		// 12.6 MP, lossless WebP at quality 100: several seconds of CPU on any host (6 s here). A host fast enough to finish
		// under 1 s → make image bigger, never lengthen timeout.
		it('SECURITY: an encode that runs past the timeout is stopped: refused, no output, source kept, place free again', async function () {
			this.timeout(120_000)
			const big = path.join(dir, 'big.jpg')
			await noise(4096, 3072).jpeg({ quality: 90 }).toFile(big)

			const err = await failure(reEncode(big, 'webp', 100, { timeout: 1000 }))

			expect(err.message).to.equal('Error processing the image')
			expect(existsSync(path.join(dir, 'big.webp'))).to.equal(false)
			expect(existsSync(big)).to.equal(true)
			// place given back: the next call runs
			expect(await reEncode(src, 'webp')).to.equal(path.join(dir, 'src.webp'))
		})
	})

	describe('maxOutputBytes', () => {
		it('a result of exactly the cap passes, the source goes as always', async () => {
			// same pipeline as reEncode, size known upfront. `>` not `>=`: size == cap allowed
			const exact = await sharp(src).rotate().webp({ quality: 100, lossless: true }).toBuffer()

			const out = await reEncode(src, 'webp', 100, { maxOutputBytes: exact.length })

			expect(statSync(out).size).to.equal(exact.length)
			expect(existsSync(src)).to.equal(false)
		})

		it('SECURITY: a result one byte over the cap is removed and refused, the source is kept', async () => {
			const exact = await sharp(src).rotate().webp({ quality: 100, lossless: true }).toBuffer()

			const err = await failure(reEncode(src, 'webp', 100, { maxOutputBytes: exact.length - 1 }))

			expect(err.message).to.equal('Error processing the image')
			expect(existsSync(path.join(dir, 'src.webp'))).to.equal(false)
			expect(existsSync(src)).to.equal(true)
		})

		it('the cause goes to Sentry with both sizes, the caller only sees the one error', async () => {
			const exact = await sharp(src).rotate().webp({ quality: 100, lossless: true }).toBuffer()

			await failure(reEncode(src, 'webp', 100, { maxOutputBytes: 1 }))
			await probe.flush()

			expect(probe.texts()).to.deep.equal([`The image is ${exact.length} bytes after the re-encode, over the limit of 1`])
		})

		it('with no cap a large result is kept', async () => {
			const out = await reEncode(src, 'webp', 100, { maxOutputBytes: undefined })

			expect(statSync(out).size).to.be.greaterThan(1000)
		})

		// Old behaviour: output path == source path (same extension) → `sharp` wrote over the caller's file, then the cap check
		// `rm`-ed it → caller lost its only copy. Now source written back as it was. Mode 0o640 chosen ≠ default 0o644/0o664 → a
		// rewrite that recreates the file (new inode, default mode) fails the mode assert.
		for (const ext of ['jpeg', 'png', 'webp'] as const) {
			it(`SECURITY: ${ext} output that is the source path over the cap: refused, the source ends byte for byte as it was, same mode`, async () => {
				const same = path.join(dir, `same.${ext}`)
				await noise(SIDE, SIDE)[ext]().toFile(same)
				chmodSync(same, 0o640)
				const before = readFileSync(same)

				const err = await failure(reEncode(same, ext, 100, { maxOutputBytes: 1 }))

				expect(err.message).to.equal('Error processing the image')
				expect(readFileSync(same).equals(before), 'bytes of the source').to.equal(true)
				expect(permissionBits(same).toString(8)).to.equal('640')
				expect(readdirSync(dir).sort()).to.deep.equal([`same.${ext}`, 'src.png'])
			})
		}

		it('SECURITY: the same, with a mode asked for: the source keeps its own mode and bytes', async () => {
			const same = path.join(dir, 'same.jpeg')
			await noise(SIDE, SIDE).jpeg().toFile(same)
			chmodSync(same, 0o644)
			const before = readFileSync(same)

			await failure(reEncode(same, 'jpeg', 100, { maxOutputBytes: 1, mode: 0o600 }))

			expect(readFileSync(same).equals(before)).to.equal(true)
			expect(permissionBits(same).toString(8)).to.equal('644')
		})

		it('an output that is the source path under the cap is the new result, not the source bytes', async () => {
			const same = path.join(dir, 'same.jpeg')
			await noise(SIDE, SIDE).jpeg({ quality: 100 }).toFile(same)
			const before = readFileSync(same)

			await reEncode(same, 'jpeg', 30, { maxOutputBytes: before.length })

			expect(readFileSync(same).equals(before)).to.equal(false)
		})

		it('a path that differs from the source: the over-cap output is removed and the source is not written to', async () => {
			const before = readFileSync(src)
			const writeFile = sinon.spy(fsp, 'writeFile')

			await failure(reEncode(src, 'webp', 100, { maxOutputBytes: 1 }))

			expect(writeFile.called, 'nothing is written back').to.equal(false)
			expect(readFileSync(src).equals(before)).to.equal(true)
			expect(existsSync(path.join(dir, 'src.webp'))).to.equal(false)
		})

		it('a refused result leaves nothing else in the folder', async () => {
			await failure(reEncode(src, 'webp', 100, { maxOutputBytes: 1 }))

			expect(existsSync(path.join(dir, 'src.webp'))).to.equal(false)
			expect(existsSync(src)).to.equal(true)
		})
	})

	describe('mode', () => {
		let umask: number

		beforeEach(() => {
			umask = process.umask(0o002)
		})

		afterEach(() => {
			process.umask(umask)
		})

		for (const mode of [0o600, 0o640]) {
			it(`SECURITY: mode ${mode.toString(8)} → the output file has that mode, for each output format`, async () => {
				for (const ext of ['webp', 'jpeg', 'png'] as const) {
					const from = path.join(dir, `from-${ext}.gif`)
					writeFileSync(from, await noise(SIDE, SIDE).png().toBuffer())

					const out = await reEncode(from, ext, 80, { mode })

					expect(permissionBits(out).toString(8), ext).to.equal(mode.toString(8))
				}
			})
		}

		it('the umask masks the mode, as it masks the mode of the stored upload', async () => {
			process.umask(0o027)

			const out = await reEncode(src, 'webp', 100, { mode: 0o666 })

			expect(permissionBits(out).toString(8)).to.equal('640')
		})

		it('the output is created empty with the mode before sharp writes: one exclusive create, with that mode', async () => {
			const writeFile = sinon.spy(fsp, 'writeFile')

			const out = await reEncode(src, 'webp', 100, { mode: 0o600 })

			expect(writeFile.args).to.deep.equal([[out, '', { mode: 0o600, flag: 'wx' }]])
		})

		// planted file / symlink at the output path = how a local user defeats `mode` (file keeps ITS mode and owner) or aims the
		// write at another file (symlink). `wx` → EEXIST for both, dangling link included. Nothing planted may change.
		describe('something already at the output path', () => {
			it('SECURITY: a planted regular file is refused: the file keeps its content and mode, the source is kept', async () => {
				const planted = path.join(dir, 'src.webp')
				writeFileSync(planted, 'planted by somebody else')
				chmodSync(planted, 0o666)

				const err = await failure(reEncode(src, 'webp', 100, { mode: 0o600 }))

				expect(err.message).to.equal('Error processing the image')
				expect(readFileSync(planted, 'utf8')).to.equal('planted by somebody else')
				expect(permissionBits(planted).toString(8)).to.equal('666')
				expect(existsSync(src)).to.equal(true)
			})

			it('SECURITY: a planted symlink is refused and not followed: the file it points at is not written', async () => {
				const target = path.join(dir, 'target.txt')
				writeFileSync(target, 'the file of somebody else')
				symlinkSync(target, path.join(dir, 'src.webp'))

				const err = await failure(reEncode(src, 'webp', 100, { mode: 0o600 }))

				expect(err.message).to.equal('Error processing the image')
				expect(readFileSync(target, 'utf8')).to.equal('the file of somebody else')
				expect(lstatSync(path.join(dir, 'src.webp')).isSymbolicLink()).to.equal(true)
				expect(existsSync(src)).to.equal(true)
			})

			it('SECURITY: a planted dangling symlink is refused and the file it names is not created', async () => {
				const target = path.join(dir, 'does-not-exist.txt')
				symlinkSync(target, path.join(dir, 'src.webp'))

				await failure(reEncode(src, 'webp', 100, { mode: 0o600 }))

				expect(existsSync(target)).to.equal(false)
			})

			it('the cause goes to Sentry, the caller only sees the one error', async () => {
				writeFileSync(path.join(dir, 'src.webp'), 'planted')

				await failure(reEncode(src, 'webp', 100, { mode: 0o600 }))
				await probe.flush()

				expect(probe.texts()[0]).to.contain('EEXIST')
			})

			it('without a mode nothing is created beforehand, so the result still lands on a file that is there', async () => {
				writeFileSync(path.join(dir, 'src.webp'), 'left from an earlier run')

				const out = await reEncode(src, 'webp', 100)

				expect(readFileSync(out).equals(Buffer.from('left from an earlier run'))).to.equal(false)
			})
		})

		it('no mode → no file is created beforehand', async () => {
			const writeFile = sinon.spy(fsp, 'writeFile')

			await reEncode(src, 'webp')

			expect(writeFile.called).to.equal(false)
		})

		it('an output that is the source path keeps its content readable and takes the mode when it is new', async () => {
			const same = path.join(dir, 'same.jpeg')
			await noise(SIDE, SIDE).jpeg().toFile(same)
			chmodSync(same, 0o644)

			const out = await reEncode(same, 'jpeg', 80, { mode: 0o600 })

			expect(out).to.equal(same)
			expect((await sharp(out).metadata()).width).to.equal(SIDE)
			// `a` creates, never truncates, and never changes a file that is there: the mode of that file stays
			expect(permissionBits(out).toString(8)).to.equal('644')
		})

		// source file exists by definition → `wx` would refuse every in-place call that asks for a mode
		it('an output that is the source path is not created exclusively: the one create appends nothing', async () => {
			const same = path.join(dir, 'same.jpeg')
			await noise(SIDE, SIDE).jpeg().toFile(same)
			const writeFile = sinon.spy(fsp, 'writeFile')

			await reEncode(same, 'jpeg', 80, { mode: 0o600 })

			expect(writeFile.args).to.deep.equal([[same, '', { mode: 0o600, flag: 'a' }]])
		})
	})
})
