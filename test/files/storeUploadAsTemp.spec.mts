import { isValidUuidV4 } from '@lib/isValidUuidV4.mjs'
import { expect } from 'chai'
import { createReadStream, unlinkSync, existsSync, statSync } from 'node:fs'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'os'
import path from 'path'

// Static import → module body (MAX_FILE_SIZE) evaluated at load, before any test. A dynamic import inside one
// test would tie module-level code to that one test only → default-limit mutant never face the limit tests.
import { storeUploadAsTemp } from '../../dist/files/storeUploadAsTemp.mjs'

// storeUploadAsTemp write to /tmp (UPLOAD_TEMP_DIRECTORY_URL = '/tmp'). Real streams + real /tmp →
// cleanup in afterEach.

const createdFiles: string[] = []

function makeUploadFromBuffer(buf: Buffer, filename: string) {
	// real temp file → createReadStream work
	const srcPath = path.join(os.tmpdir(), `test-src-${Date.now()}.bin`)
	writeFileSync(srcPath, buf)
	createdFiles.push(srcPath)
	return Promise.resolve({
		createReadStream: () => createReadStream(srcPath),
		filename,
		mimetype: 'image/jpeg',
		encoding: '7bit'
	})
}

function makeUploadFromStream(readStream: NodeJS.ReadableStream, filename: string) {
	return Promise.resolve({
		createReadStream: () => readStream,
		filename,
		mimetype: 'image/jpeg',
		encoding: '7bit'
	})
}

describe('storeUploadAsTemp', () => {
	afterEach(() => {
		// clean up source files
		for (const f of createdFiles.splice(0)) {
			try { if (existsSync(f)) unlinkSync(f) } catch {}
		}
	})

	it('returns originalFilename, uuid-based fileName, and filePath on success', async () => {
		const { storeUploadAsTemp } = await import('../../dist/files/storeUploadAsTemp.mjs')
		const upload = makeUploadFromBuffer(Buffer.from('hello'), 'photo.JPG')
		const result = await storeUploadAsTemp(upload)

		expect(result.originalFilename).to.equal('photo.JPG')
		expect(result.fileName).to.match(/^[0-9a-f-]+\.jpg$/)
		// stem = lowercase v4 uuid (node:crypto randomUUID)
		expect(isValidUuidV4(result.fileName.slice(0, -'.jpg'.length))).to.equal(true)
		expect(result.filePath).to.equal(`/tmp/${result.fileName}`)

		// clean up the dest file too
		try { if (existsSync(result.filePath)) unlinkSync(result.filePath) } catch {}
	})

	it('preserves lowercase extension from filename', async () => {
		const { storeUploadAsTemp } = await import('../../dist/files/storeUploadAsTemp.mjs')
		const upload = makeUploadFromBuffer(Buffer.from('data'), 'DOC.PNG')
		const result = await storeUploadAsTemp(upload)
		expect(result.fileName).to.match(/\.png$/)
		try { if (existsSync(result.filePath)) unlinkSync(result.filePath) } catch {}
	})

	it('rejects an oversize upload and removes the partial file', async () => {
		// This test used to document the opposite: destroy() emit 'close' → Promise resolved before the unlink
		// callback's reject() could run → an oversize upload reported SUCCESS while returning a path just deleted.
		// Rejection now issued from the 'close' handler itself, after cleanup → no race to lose.
		const { storeUploadAsTemp } = await import('../../dist/files/storeUploadAsTemp.mjs')
		const bigBuf = Buffer.alloc(1024 * 100) // 100 KB against a 1-byte limit
		const upload = makeUploadFromBuffer(bigBuf, 'big.jpg')

		let caught: unknown
		let result: { filePath: string } | undefined
		try {
			result = await storeUploadAsTemp(upload, 1)
		} catch (e) {
			caught = e
		}

		expect(caught, 'an oversize upload must reject').to.be.instanceOf(Error)
		expect((caught as Error).message).to.contain('exceeds the limit')
		expect(result, 'no IStoreFile may be returned for a rejected upload').to.equal(undefined)
	})

	it('rejects with the underlying error when the read stream fails', async () => {
		// Same defect as the size-limit path: writeStream.on('error') unlinked then rejected from the unlink
		// callback, but 'close' had already resolved the Promise → a FAILED upload reported success. Error now
		// recorded, and the single settle point in 'close' reject with it. Old code also rejected with
		// 'File size exceeds the limit.' whatever the cause; the real error propagate now.
		const { storeUploadAsTemp } = await import('../../dist/files/storeUploadAsTemp.mjs')
		const { Readable } = await import('node:stream')
		const errStream = new Readable({
			read() {
				process.nextTick(() => this.destroy(new Error('read stream destroyed')))
			}
		})

		const upload = makeUploadFromStream(errStream, 'fail.jpg')

		let caught: unknown
		let result: { filePath: string } | undefined
		try {
			result = await storeUploadAsTemp(upload)
		} catch (e) {
			caught = e
		}

		expect(caught, 'a failed upload must reject').to.be.instanceOf(Error)
		expect((caught as Error).message).to.equal('read stream destroyed')
		expect(result, 'no IStoreFile may be returned for a failed upload').to.equal(undefined)
	})

	it('accepts an upload exactly at the limit and rejects one byte over, naming the limit', async () => {
		// `>` not `>=`: size == limit is allowed.
		const ok = await storeUploadAsTemp(makeUploadFromBuffer(Buffer.alloc(10), 'edge.jpg'), 10)
		expect(statSync(ok.filePath).size).to.equal(10)
		unlinkSync(ok.filePath)

		let caught: unknown
		try {
			await storeUploadAsTemp(makeUploadFromBuffer(Buffer.alloc(11), 'edge.jpg'), 10)
		} catch (e) {
			caught = e
		}
		expect((caught as Error | undefined)?.message).to.equal('File size exceeds the limit of 10 bytes')
	})

	it('default limit is 5 MiB: 5 MiB passes, 5 MiB + 1 byte is rejected', async () => {
		const limit = 5 * 1024 * 1024
		const ok = await storeUploadAsTemp(makeUploadFromBuffer(Buffer.alloc(limit), 'five.jpg'))
		expect(statSync(ok.filePath).size).to.equal(limit)
		unlinkSync(ok.filePath)

		let caught: unknown
		try {
			await storeUploadAsTemp(makeUploadFromBuffer(Buffer.alloc(limit + 1), 'five.jpg'))
		} catch (e) {
			caught = e
		}
		expect((caught as Error | undefined)?.message).to.equal(`File size exceeds the limit of ${limit} bytes`)
	})

	it('oversize upload stops the write stream: rejects even when the source never ends', async function () {
		// No destroy() → 'close' only fire when source end → promise hang. Source here push once, never end.
		this.timeout(3000)
		const { Readable } = await import('node:stream')
		let pushed = false
		const endless = new Readable({
			read() {
				if (!pushed) {
					pushed = true
					this.push(Buffer.alloc(100))
				}
			}
		})

		let caught: unknown
		try {
			await storeUploadAsTemp(makeUploadFromStream(endless, 'endless.jpg'), 1)
		} catch (e) {
			caught = e
		} finally {
			endless.destroy()
		}
		expect((caught as Error | undefined)?.message).to.equal('File size exceeds the limit of 1 bytes')
	})
})

describe('storeUploadAsTemp — options object', () => {
	let dir: string

	beforeEach(() => {
		dir = mkdtempSync(path.join(os.tmpdir(), 'store.opts.'))
	})

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true })
		for (const f of createdFiles.splice(0)) {
			try { if (existsSync(f)) unlinkSync(f) } catch {}
		}
	})

	const failure = async (run: Promise<unknown>) => {
		try {
			await run
		} catch (e) {
			return e as Error
		}
		return expect.fail('expected a rejection')
	}

	it('writes into dir', async () => {
		const result = await storeUploadAsTemp(makeUploadFromBuffer(Buffer.from('hello'), 'a.png'), { dir })

		expect(result.filePath).to.equal(path.join(dir, result.fileName))
		expect(readdirSync(dir)).to.deep.equal([result.fileName])
	})

	it('maxFileSize: exactly the limit passes, one byte over is refused and leaves nothing in dir', async () => {
		const ok = await storeUploadAsTemp(makeUploadFromBuffer(Buffer.alloc(10), 'a.png'), { dir, maxFileSize: 10 })
		unlinkSync(ok.filePath)

		const err = await failure(
			storeUploadAsTemp(makeUploadFromBuffer(Buffer.alloc(11), 'a.png'), { dir, maxFileSize: 10 })
		)

		expect(err.message).to.equal('File size exceeds the limit of 10 bytes')
		expect(readdirSync(dir)).to.deep.equal([])
	})

	it('an options object without maxFileSize keeps the 5 MiB limit', async () => {
		const limit = 5 * 1024 * 1024

		const err = await failure(storeUploadAsTemp(makeUploadFromBuffer(Buffer.alloc(limit + 1), 'a.png'), { dir }))

		expect(err.message).to.equal(`File size exceeds the limit of ${limit} bytes`)
		expect(readdirSync(dir)).to.deep.equal([])
	})

	it('an options object without dir writes to /tmp', async () => {
		const result = await storeUploadAsTemp(makeUploadFromBuffer(Buffer.from('x'), 'a.png'), { maxFileSize: 10 })
		createdFiles.push(result.filePath)

		expect(result.filePath).to.equal(`/tmp/${result.fileName}`)
	})

	it('rejects when dir does not exist', async () => {
		const missing = path.join(dir, 'missing')

		const err = await failure(storeUploadAsTemp(makeUploadFromBuffer(Buffer.from('x'), 'a.png'), { dir: missing }))

		expect((err as NodeJS.ErrnoException).code).to.equal('ENOENT')
	})

	for (const maxFileSize of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
		it(`maxFileSize ${maxFileSize} → TypeError before the upload is read`, async () => {
			let read = false
			const upload = Promise.resolve({
				createReadStream: () => {
					read = true
					return createReadStream('/dev/null')
				},
				filename: 'a.png',
				mimetype: 'image/png',
				encoding: '7bit'
			})

			const err = await failure(storeUploadAsTemp(upload, { dir, maxFileSize }))

			expect(err).to.be.instanceOf(TypeError)
			expect(err.message).to.equal(`Invalid maxFileSize: expected a whole number from 1 to ${Number.MAX_SAFE_INTEGER}`)
			expect(read).to.equal(false)
		})
	}

	for (const [options, message] of [
		[{ dir: '' }, 'Invalid dir: expected the path of a folder'],
		[{ tempDir: '/tmp' }, 'Unknown key in options: tempDir'],
		[{ maxFilesize: 10 }, 'Unknown key in options: maxFilesize'],
		[null, 'Invalid options: expected an object']
	] as const) {
		it(`${JSON.stringify(options)} → TypeError before the upload is read`, async () => {
			let read = false
			const upload = Promise.resolve({
				createReadStream: () => {
					read = true
					return createReadStream('/dev/null')
				},
				filename: 'a.png',
				mimetype: 'image/png',
				encoding: '7bit'
			})

			const err = await failure(storeUploadAsTemp(upload, options as object))

			expect(err).to.be.instanceOf(TypeError)
			expect(err.message).to.equal(message)
			expect(read).to.equal(false)
		})
	}

	it('SECURITY: the number form refuses NaN before the upload is read, as the options form does', async () => {
		// NaN = unset env var through Number(). `size > NaN` always false → before the fix no cap at all.
		let read = false
		const upload = Promise.resolve({
			createReadStream: () => {
				read = true
				return createReadStream('/dev/null')
			},
			filename: 'a.png',
			mimetype: 'image/png',
			encoding: '7bit'
		})

		const err = await failure(storeUploadAsTemp(upload, Number.NaN))

		expect(err).to.be.instanceOf(TypeError)
		expect(err.message).to.equal('Invalid maxFileSize: expected a number, not NaN')
		expect(read).to.equal(false)
	})

	it('the number form keeps its other values: Infinity is no limit, a negative one refuses every byte', async () => {
		const big = await storeUploadAsTemp(makeUploadFromBuffer(Buffer.alloc(100), 'a.png'), Number.POSITIVE_INFINITY)
		createdFiles.push(big.filePath)
		expect(statSync(big.filePath).size).to.equal(100)

		const err = await failure(storeUploadAsTemp(makeUploadFromBuffer(Buffer.alloc(1), 'a.png'), -1))

		expect(err.message).to.equal('File size exceeds the limit of -1 bytes')

		// size checked per 'data' chunk only → empty upload has none → accepted, as with 0 (docs say so)
		const empty = await storeUploadAsTemp(makeUploadFromBuffer(Buffer.alloc(0), 'a.png'), -1)
		createdFiles.push(empty.filePath)
		expect(statSync(empty.filePath).size).to.equal(0)
	})

	it('the number form is used as it is: 0 accepts an empty upload only', async () => {
		const ok = await storeUploadAsTemp(makeUploadFromBuffer(Buffer.alloc(0), 'a.png'), 0)
		createdFiles.push(ok.filePath)

		const err = await failure(storeUploadAsTemp(makeUploadFromBuffer(Buffer.alloc(1), 'a.png'), 0))

		expect(err.message).to.equal('File size exceeds the limit of 0 bytes')
	})
})

describe('storeUploadAsTemp — stored name, allowed extensions, mode', () => {
	let dir: string
	let reads: number

	// src file per upload: real stream. `reads` = how often the upload was opened
	const upload = (filename: string) => {
		const srcPath = path.join(dir, '.src')
		writeFileSync(srcPath, 'hello')
		return Promise.resolve({
			createReadStream: () => {
				reads++
				return createReadStream(srcPath)
			},
			filename,
			mimetype: 'x/y',
			encoding: '7bit'
		})
	}

	const failure = async (run: Promise<unknown>) => {
		try {
			await run
		} catch (e) {
			return e as Error
		}
		return expect.fail('expected a rejection')
	}

	const stored = () => readdirSync(dir).filter((name) => name !== '.src')
	const permissionBits = (file: string) => statSync(file).mode & 0o777

	beforeEach(() => {
		dir = mkdtempSync(path.join(os.tmpdir(), 'store.name.'))
		reads = 0
	})

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true })
	})

	describe('extension kept in the stored name', () => {
		// client ext = only client-chosen part of the name. Kept only if dot + 1..16 [a-z0-9] after toLowerCase
		for (const [filename, kept] of [
			['photo.JPG', '.jpg'],
			['model.glb', '.glb'],
			['a.tar.gz', '.gz'],
			['a.7z', '.7z'],
			['a.0', '.0'],
			[`a.${'x'.repeat(16)}`, `.${'x'.repeat(16)}`],
			['noextension', ''],
			['.htaccess', ''],
			['a.', ''],
			[`a.${'x'.repeat(17)}`, ''],
			['a.p hp', ''],
			['a.jpg ', ''],
			['a.<script>', ''],
			['a.é', ''],
			['a.‮gpj', ''],
			['a.\0pdf', ''],
			['a.html\n', '']
		] as const) {
			it(`SECURITY: ${JSON.stringify(filename)} is stored as a uuid${kept === '' ? ' with no extension' : ` and ${kept}`}`, async () => {
				const result = await storeUploadAsTemp(upload(filename), { dir })

				expect(result.fileName).to.match(new RegExp(`^[0-9a-f-]{36}${kept.replace('.', '\\.')}$`))
				expect(result.filePath).to.equal(path.join(dir, result.fileName))
				expect(stored()).to.deep.equal([result.fileName])
				expect(result.originalFilename).to.equal(filename)
			})
		}
	})

	describe('allowedExtensions', () => {
		it('an upload whose extension is on the list is stored, whatever the case', async () => {
			const result = await storeUploadAsTemp(upload('Photo.PNG'), { dir, allowedExtensions: ['.jpg', '.png'] })

			expect(result.fileName).to.match(/\.png$/)
			expect(stored()).to.deep.equal([result.fileName])
		})

		for (const filename of ['a.exe', 'a.html', 'a.pngx', 'a', 'a.', '.png', 'png', 'a.p ng', 'a.\0png', 'a.png.exe']) {
			it(`SECURITY: ${JSON.stringify(filename)} is refused before the upload is opened: no read, no file`, async () => {
				const err = await failure(storeUploadAsTemp(upload(filename), { dir, allowedExtensions: ['.jpg', '.png'] }))

				expect(err.message).to.equal('Invalid file extension')
				expect(err).to.not.be.instanceOf(TypeError)
				expect(reads).to.equal(0)
				expect(stored()).to.deep.equal([])
			})
		}

		it('no list → no check', async () => {
			const result = await storeUploadAsTemp(upload('a.exe'), { dir, allowedExtensions: undefined })

			expect(result.fileName).to.match(/\.exe$/)
		})

		for (const allowedExtensions of [[], ['jpg'], ['.JPG'], '.jpg', null, [1]]) {
			it(`${JSON.stringify(allowedExtensions)} → TypeError before the upload is opened`, async () => {
				const err = await failure(storeUploadAsTemp(upload('a.jpg'), { dir, allowedExtensions: allowedExtensions as never }))

				expect(err).to.be.instanceOf(TypeError)
				expect(err.message).to.equal(
					"Invalid allowedExtensions: expected a non-empty array of lower-case extensions such as ['.jpg']"
				)
				expect(reads).to.equal(0)
			})
		}
	})

	describe('mode', () => {
		let umask: number

		beforeEach(() => {
			umask = process.umask(0o002)
		})

		afterEach(() => {
			process.umask(umask)
		})

		for (const mode of [0o600, 0o640, 0o444]) {
			it(`SECURITY: mode ${mode.toString(8)} gives the stored file that mode`, async () => {
				const result = await storeUploadAsTemp(upload('a.png'), { dir, mode })

				expect(permissionBits(result.filePath).toString(8)).to.equal(mode.toString(8))
			})
		}

		it('the umask masks the mode', async () => {
			process.umask(0o027)

			const result = await storeUploadAsTemp(upload('a.png'), { dir, mode: 0o666 })

			expect(permissionBits(result.filePath).toString(8)).to.equal('640')
		})

		it('no mode: the default of Node.js, 0o666 minus the umask, in the options form and in the number form', async () => {
			process.umask(0o027)

			const options = await storeUploadAsTemp(upload('a.png'), { dir })
			const explicit = await storeUploadAsTemp(upload('a.png'), { dir, mode: undefined })
			const number = await storeUploadAsTemp(upload('a.png'), 1000)

			expect(permissionBits(options.filePath).toString(8)).to.equal('640')
			expect(permissionBits(explicit.filePath).toString(8)).to.equal('640')
			expect(permissionBits(number.filePath).toString(8)).to.equal('640')
			unlinkSync(number.filePath)
		})

		for (const mode of [0, -1, 0o1000, 0o4755, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '600']) {
			it(`SECURITY: mode ${String(mode)} (${typeof mode}) → TypeError before the upload is opened`, async () => {
				const err = await failure(storeUploadAsTemp(upload('a.png'), { dir, mode: mode as number }))

				expect(err).to.be.instanceOf(TypeError)
				expect(err.message).to.equal('Invalid mode: expected a whole number from 1 to 511')
				expect(reads).to.equal(0)
				expect(stored()).to.deep.equal([])
			})
		}
	})
})
