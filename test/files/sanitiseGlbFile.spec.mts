import fsp from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { availableParallelism } from 'node:os'
import threads from 'node:worker_threads'

import { expect } from 'chai'
import fs from 'fs-extra'
import os from 'os'
import path from 'path'
import sinon from 'sinon'

import { sanitiseGlbFile } from '../../dist/files/sanitiseGlbFile.mjs'
import { fakeWorkers, type IFakeWorkers } from '../helpers/fakeWorker.mjs'
import { buildGlb, indexedTriangleGlb, packGlb, patchGlbJson } from '../helpers/glbFixtures.mjs'

describe('files/sanitiseGlbFile', function () {
	this.timeout(60_000)
	let tmpFile: string

	beforeEach(() => {
		tmpFile = path.join(os.tmpdir(), `koa-utils-glbfile-${Date.now()}-${Math.random()}.glb`)
	})

	afterEach(async () => {
		sinon.restore()
		syncBuiltinESMExports()
		await fs.remove(tmpFile)
	})

	it('accepted: the file at the path now holds the sanitised bytes', async () => {
		const input = await buildGlb({ extras: true, triangles: 20 })
		await fs.writeFile(tmpFile, input)
		const result = await sanitiseGlbFile(tmpFile)
		expect(result.accepted).to.equal(true)
		if (!result.accepted) return
		const onDisk = await fs.readFile(tmpFile)
		expect(Buffer.from(result.glb).equals(onDisk)).to.equal(true)
		expect(onDisk.includes('extras-payload')).to.equal(false)
		expect(onDisk.length).to.equal(result.stats.outputBytes)
		expect(result.stats.inputBytes).to.equal(input.length)
	})

	it('rejected: the file is deleted, like the extension and MIME validators do', async () => {
		const hostile = patchGlbJson(await buildGlb({ textures: [{ format: 'png' }] }), (json) => {
			json['images'][0].uri = '../../etc/passwd'
		})
		await fs.writeFile(tmpFile, hostile)
		const result = await sanitiseGlbFile(tmpFile)
		expect(result.accepted).to.equal(false)
		expect(result.reasons.map((reason) => reason.code)).to.include('URI_EXTERNAL')
		expect(await fs.pathExists(tmpFile)).to.equal(false)
	})

	it('not a GLB at all: rejected and deleted', async () => {
		await fs.writeFile(tmpFile, 'plain text, not a model')
		const result = await sanitiseGlbFile(tmpFile)
		expect(result.reasons.map((reason) => reason.code)).to.deep.equal(['GLB_BAD_MAGIC'])
		expect(await fs.pathExists(tmpFile)).to.equal(false)
	})

	it('the size gate is exact: maxBytes equal to the file passes, one less rejects and deletes', async () => {
		const input = await buildGlb({ triangles: 5 })
		await fs.writeFile(tmpFile, input)
		expect((await sanitiseGlbFile(tmpFile, { maxBytes: input.length })).accepted).to.equal(true)
		await fs.writeFile(tmpFile, input)
		const result = await sanitiseGlbFile(tmpFile, { maxBytes: input.length - 1 })
		expect(result.accepted).to.equal(false)
		expect(result.reasons).to.deep.equal([
			{ code: 'GLB_TOO_LARGE', message: `the file has ${input.length} bytes, the limit is ${input.length - 1}` }
		])
		expect(result.stats.inputBytes).to.equal(input.length)
		expect(await fs.pathExists(tmpFile)).to.equal(false)
	})

	it('a file over the default limit is refused from its size alone', async () => {
		await fs.writeFile(tmpFile, '')
		await fs.truncate(tmpFile, 40 * 1024 * 1024)
		const result = await sanitiseGlbFile(tmpFile)
		expect(result.reasons).to.deep.equal([
			{ code: 'GLB_TOO_LARGE', message: `the file has ${40 * 1024 * 1024} bytes, the limit is ${32 * 1024 * 1024}` }
		])
		expect(result.stats.inputBytes).to.equal(40 * 1024 * 1024)
		expect(await fs.pathExists(tmpFile)).to.equal(false)
	})

	it('a file over the limit is not read at all', async () => {
		const read = sinon.spy(fsp, 'readFile')
		syncBuiltinESMExports()
		await fs.writeFile(tmpFile, 'x'.repeat(200))
		const result = await sanitiseGlbFile(tmpFile, { maxBytes: 100 })
		expect(result.accepted).to.equal(false)
		expect(read.args.some(([file]) => file === tmpFile)).to.equal(false)
	})

	it('a rejected file that someone else already removed is not an error', async () => {
		const real = fsp.readFile.bind(fsp) as unknown as (file: string) => Promise<Buffer>
		sinon.stub(fsp, 'readFile').callsFake((async (file: string) => {
			const bytes = await real(file)
			await fs.remove(file)
			return bytes
		}) as unknown as typeof fsp.readFile)
		syncBuiltinESMExports()
		await fs.writeFile(tmpFile, 'plain text, not a model')
		const result = await sanitiseGlbFile(tmpFile)
		expect(result.accepted).to.equal(false)
		expect(await fs.pathExists(tmpFile)).to.equal(false)
	})

	describe('SECURITY: a hostile file never stays on disk', () => {
		const failure = (code: string): NodeJS.ErrnoException => Object.assign(new Error(`${code}: simulated`), { code })
		const settle = async (promise: Promise<unknown>): Promise<unknown> => {
			try {
				await promise
			} catch (error) {
				return error
			}
			return undefined
		}

		it('an extension entry that is an object: rejected, not thrown, and the file is deleted', async () => {
			await fs.writeFile(tmpFile, packGlb({ asset: { version: '2.0' }, extensionsUsed: [{ toString: 0 }] }))
			const result = await sanitiseGlbFile(tmpFile)
			expect(result.reasons.map((reason) => reason.code)).to.deep.equal(['EXTENSION_NOT_ALLOWED'])
			expect(await fs.pathExists(tmpFile)).to.equal(false)
		})

		it('a model the writer cannot write (meshopt, 4 indices): rejected as REWRITE_FAILED, the file is deleted', async () => {
			await fs.writeFile(tmpFile, indexedTriangleGlb(4, true))
			const result = await sanitiseGlbFile(tmpFile)
			expect(result.reasons.map((reason) => reason.code)).to.deep.equal(['REWRITE_FAILED'])
			expect(await fs.pathExists(tmpFile)).to.equal(false)
		})

		it('a JSON chunk nested 20000 deep: rejected, the process lives, the file is deleted', async () => {
			await fs.writeFile(tmpFile, packGlb(`{"asset":{"version":"2.0"},"extras":${'['.repeat(20_000)}${']'.repeat(20_000)}}`))
			const result = await sanitiseGlbFile(tmpFile)
			expect(result.reasons.map((reason) => reason.code)).to.deep.equal(['JSON_INVALID'])
			expect(await fs.pathExists(tmpFile)).to.equal(false)
		})

		it('the sanitiser throws: the file is deleted and the same error is thrown again', async () => {
			// thread cannot start → error not about file, not a limit → no result, like any stage bug
			const cause = new Error('no thread')
			sinon.stub(threads, 'Worker').throws(cause)
			syncBuiltinESMExports()
			await fs.writeFile(tmpFile, await buildGlb())
			expect(await settle(sanitiseGlbFile(tmpFile))).to.equal(cause)
			expect(await fs.pathExists(tmpFile)).to.equal(false)
		})

		it('the sanitiser throws and rm fails as well: the error of the sanitiser is the one thrown', async () => {
			const cause = new Error('no thread')
			sinon.stub(threads, 'Worker').throws(cause)
			const removal = sinon.stub(fsp, 'rm').rejects(failure('EPERM'))
			syncBuiltinESMExports()
			await fs.writeFile(tmpFile, await buildGlb())
			expect(await settle(sanitiseGlbFile(tmpFile))).to.equal(cause)
			expect(removal.callCount).to.equal(1)
		})

		it('the file cannot be read: the error of fs is thrown and the file is left alone', async () => {
			const cause = failure('EIO')
			sinon.stub(fsp, 'readFile').rejects(cause)
			const removal = sinon.spy(fsp, 'rm')
			syncBuiltinESMExports()
			const input = await buildGlb()
			await fs.writeFile(tmpFile, input)
			expect(await settle(sanitiseGlbFile(tmpFile))).to.equal(cause)
			expect(removal.called).to.equal(false)
			expect((await fs.readFile(tmpFile)).length).to.equal(input.length)
		})

		it('the write of the sanitised bytes fails (ENOSPC): the file is deleted and that error is thrown, not a raw leftover', async () => {
			const cause = failure('ENOSPC')
			sinon.stub(fsp, 'writeFile').rejects(cause)
			const removal = sinon.spy(fsp, 'rm')
			syncBuiltinESMExports()
			await fs.writeFile(tmpFile, await buildGlb())
			expect(await settle(sanitiseGlbFile(tmpFile))).to.equal(cause)
			expect(await fs.pathExists(tmpFile)).to.equal(false)
			expect(removal.args).to.deep.equal([[tmpFile, { force: true }]])
		})

		it('the write fails and rm fails too: the error of the write is thrown', async () => {
			const cause = failure('EIO')
			sinon.stub(fsp, 'writeFile').rejects(cause)
			sinon.stub(fsp, 'rm').rejects(failure('EPERM'))
			syncBuiltinESMExports()
			await fs.writeFile(tmpFile, await buildGlb())
			expect(await settle(sanitiseGlbFile(tmpFile))).to.equal(cause)
		})

		it('a write that half-worked is not left behind: the path holds no truncated GLB', async () => {
			// cast: real writeFile has overloads, spec call only (file, data) → narrow signature
			const real = fsp.writeFile.bind(fsp) as unknown as (file: string, data: Uint8Array) => Promise<void>
			// cast: fake writeFile writes 100 bytes then fails, signature narrower than overloaded real one
			sinon.stub(fsp, 'writeFile').callsFake((async (file: string, data: Uint8Array) => {
				await real(file, data.subarray(0, 100))
				throw failure('ENOSPC')
			}) as unknown as typeof fsp.writeFile)
			syncBuiltinESMExports()
			await fs.writeFile(tmpFile, await buildGlb())
			expect((await settle(sanitiseGlbFile(tmpFile)) as NodeJS.ErrnoException).code).to.equal('ENOSPC')
			expect(await fs.pathExists(tmpFile)).to.equal(false)
		})

		it('a good file is written once and rm is not called', async () => {
			const removal = sinon.spy(fsp, 'rm')
			syncBuiltinESMExports()
			await fs.writeFile(tmpFile, await buildGlb())
			expect((await sanitiseGlbFile(tmpFile)).accepted).to.equal(true)
			expect(removal.called).to.equal(false)
			expect(await fs.pathExists(tmpFile)).to.equal(true)
		})
	})

	it('an invalid option throws before the file is touched', async () => {
		const input = await buildGlb()
		await fs.writeFile(tmpFile, input)
		let caught: unknown
		try {
			await sanitiseGlbFile(tmpFile, { maxNodes: 0 })
		} catch (e) {
			caught = e
		}
		expect(caught).to.be.instanceOf(TypeError)
		expect((await fs.readFile(tmpFile)).length).to.equal(input.length)
	})

	it('a path that does not exist throws the error of fs', async () => {
		let caught: unknown
		try {
			await sanitiseGlbFile(path.join(os.tmpdir(), `koa-utils-missing-${Math.random()}.glb`))
		} catch (e) {
			caught = e
		}
		expect((caught as NodeJS.ErrnoException).code).to.equal('ENOENT')
	})

	it('timeout and maxWaiting must be whole numbers: TypeError before the file is touched', async () => {
		const input = await buildGlb()
		await fs.writeFile(tmpFile, input)
		const run = async (options: object) => {
			try {
				await sanitiseGlbFile(tmpFile, options)
			} catch (e) {
				return e
			}
			return undefined
		}

		expect(await run({ timeout: 0 })).to.be.instanceOf(TypeError)
		expect(await run({ maxWaiting: 1.5 })).to.be.instanceOf(TypeError)
		expect((await fs.readFile(tmpFile)).length).to.equal(input.length)
	})

	describe('the limits of the work', () => {
		it('a sanitised file over maxOutputBytes is refused as a limit, and the stored file is not replaced', async () => {
			const input = await buildGlb({ triangles: 20 })
			await fs.writeFile(tmpFile, input)
			const write = sinon.spy(fsp, 'writeFile')
			syncBuiltinESMExports()

			const result = await sanitiseGlbFile(tmpFile, { maxOutputBytes: 10 })

			expect(result.accepted).to.equal(false)
			expect(result.reasons).to.have.length(1)
			expect(result.reasons[0]).to.include({ code: 'LIMIT_EXCEEDED', limit: 'maxOutputBytes' })
			// refused like every other file: deleted, never overwritten
			expect(write.called).to.equal(false)
			expect(await fs.pathExists(tmpFile)).to.equal(false)
		})

		it('a file whose work takes longer than the timeout is refused as TIMEOUT and deleted', async () => {
			await fs.writeFile(tmpFile, await buildGlb())

			const result = await sanitiseGlbFile(tmpFile, { timeout: 1 })

			expect(result.reasons.map((reason) => reason.code)).to.deep.equal(['TIMEOUT'])
			expect(await fs.pathExists(tmpFile)).to.equal(false)
		})
	})

	describe('the line of sanitiseGlb', () => {
		const PLACES = Math.min(4, availableParallelism())
		const BUSY = 'Too many GLB files are waiting to be sanitised'
		const REFUSED = { accepted: false, reasons: [{ code: 'GLB_BAD_MAGIC', message: 'fake' }], stats: { inputBytes: 0 } }
		const calls: Promise<unknown>[] = []
		let files: string[] = []
		let fake: IFakeWorkers | undefined

		const stored = async (): Promise<string> => {
			const file = path.join(os.tmpdir(), `koa-utils-glbline-${Date.now()}-${Math.random()}.glb`)
			files.push(file)
			await fs.writeFile(file, await buildGlb())
			return file
		}

		// call of file → stat first, turn of the line after → wait for stat of this file + 1 macrotask: call is in the line
		const inLine = async (stat: sinon.SinonSpy, file: string): Promise<void> => {
			while (!stat.args.some(([name], index) => name === file && stat.returnValues[index])) {
				await new Promise((resolve) => setImmediate(resolve))
			}
			await stat.returnValues[stat.args.findIndex(([name]) => name === file)]
			await new Promise((resolve) => setImmediate(resolve))
		}

		// pending call keep a place of the line for every later spec → all answered, whatever the spec did
		afterEach(async () => {
			let finished = false
			void Promise.allSettled(calls).then(() => {
				finished = true
			})
			let answered = 0
			while (!finished) {
				while (fake && answered < fake.workers.length) fake.workers[answered++]?.answer(REFUSED)
				await new Promise((resolve) => setImmediate(resolve))
			}
			calls.length = 0
			fake = undefined
			await Promise.all(files.map((file) => fs.remove(file)))
			files = []
		})

		it('a call takes one place for the read and the work together: as many files as places all start', async () => {
			fake = fakeWorkers()
			for (let i = 0; i < PLACES; i++) calls.push(sanitiseGlbFile(await stored()))

			await fake.started(PLACES)
			// let any thread that a call took a 2nd place for show up
			await new Promise((resolve) => setTimeout(resolve, 50))

			expect(fake.workers).to.have.length(PLACES)
		})

		it('a full line: the busy error, the file deleted, nothing read; a file that waits is not read either', async () => {
			fake = fakeWorkers()
			const stat = sinon.spy(fsp, 'stat')
			const read = sinon.spy(fsp, 'readFile')
			syncBuiltinESMExports()
			for (let i = 0; i < PLACES; i++) calls.push(sanitiseGlbFile(await stored()))
			await fake.started(PLACES)
			const waiting = await stored()
			calls.push(sanitiseGlbFile(waiting, { maxWaiting: 1 }))
			await inLine(stat, waiting)
			const refused = await stored()
			read.resetHistory()

			let caught: unknown
			try {
				await sanitiseGlbFile(refused, { maxWaiting: 1 })
			} catch (e) {
				caught = e
			}

			expect(caught).to.be.instanceOf(Error)
			expect((caught as Error).message).to.equal(BUSY)
			// as uploadTempPdf for a full line of PDF files: upload was not judged, it does not stay
			expect(await fs.pathExists(refused)).to.equal(false)
			expect(await fs.pathExists(waiting)).to.equal(true)
			expect(read.args.some(([file]) => file === refused || file === waiting)).to.equal(false)
			expect(fake.workers).to.have.length(PLACES)
		})
	})
})
