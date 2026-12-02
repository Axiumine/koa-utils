// signal + timeoutMs on putObject (string body), headObject, deleteObject, getObjectToFile. File stream side → objects.spec.mts
import { expect } from 'chai'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sinon from 'sinon'

import { createS3Client } from '../../dist/s3/createS3Client.mjs'
import { deleteObject } from '../../dist/s3/deleteObject.mjs'
import { getObjectToFile } from '../../dist/s3/getObjectToFile.mjs'
import { headObject } from '../../dist/s3/headObject.mjs'
import { putObject } from '../../dist/s3/putObject.mjs'
import { IFakeS3, startFakeS3 } from '../helpers/fakeS3.mjs'

interface ILimits {
	signal?: AbortSignal | undefined
	timeoutMs?: number | undefined
}

describe('s3 abort and deadline', () => {
	let fake: IFakeS3
	let client: ReturnType<typeof createS3Client>
	let dir: string
	let filePath: string

	// 4 calls, same limits → 1 table
	const calls: Record<string, (limits: ILimits) => Promise<unknown>> = {
		putObject: (limits) => putObject(client, { bucket: 'media', key: 'a', body: 'x', contentType: 'text/plain', ...limits }),
		headObject: (limits) => headObject(client, { bucket: 'media', key: 'a', ...limits }),
		deleteObject: (limits) => deleteObject(client, { bucket: 'media', key: 'a', ...limits }),
		getObjectToFile: (limits) => getObjectToFile(client, { bucket: 'media', key: 'a', filePath, maxBytes: 100, ...limits })
	}

	type TFailure = Error & { code?: string; cause?: unknown; $metadata?: { attempts?: number } }
	const failure = async (run: Promise<unknown>) => {
		try {
			await run
		} catch (e) {
			return e as TFailure
		}
		return expect.fail('expected a rejection')
	}

	// service that takes the req and never answers
	const hang = () => {
		fake.override = () => {}
	}

	// answer: headers + 4 of 10 bytes, then silence
	const stallBody = () => {
		fake.override = (_req, res) => {
			res.writeHead(200, { 'content-length': 10 })
			res.write('0123')
		}
	}

	beforeEach(async () => {
		fake = await startFakeS3()
		client = createS3Client({ endpoint: fake.endpoint, region: 'auto', accessKeyId: 'test', secretAccessKey: 'test' })
		fake.objects.set('media/a', { body: Buffer.from('0123456789'), contentType: 'text/plain', cacheControl: undefined })
		dir = mkdtempSync(path.join(os.tmpdir(), 's3-abort-'))
		filePath = path.join(dir, 'a.txt')
	})

	afterEach(async () => {
		sinon.restore()
		client.destroy()
		await fake.stop()
		rmSync(dir, { recursive: true, force: true })
	})

	for (const [name, call] of Object.entries(calls)) {
		describe(name, () => {
			it('timeoutMs ends a call that gets no answer: AbortError, the reason is a TimeoutError, one attempt only', async () => {
				hang()
				const started = Date.now()

				const err = await failure(call({ timeoutMs: 150 }))

				expect(err.name).to.equal('AbortError')
				expect(err.message).to.equal('Request aborted')
				expect((err.cause as Error).name).to.equal('TimeoutError')
				expect(err.$metadata?.attempts).to.equal(1)
				// default socketTimeout is 60 s → only the deadline can have ended it
				expect(Date.now() - started).to.be.lessThan(5_000)
			})

			it('signal ends a call that gets no answer: AbortError with the reason of the signal', async () => {
				hang()
				const reason = new Error('caller gave up')
				const caller = new AbortController()
				setTimeout(() => caller.abort(reason), 50)

				const err = await failure(call({ signal: caller.signal }))

				expect(err.name).to.equal('AbortError')
				expect(err.cause).to.equal(reason)
				expect(err.$metadata?.attempts).to.equal(1)
			})

			it('a signal aborted with a reason that is no Error (a string): still an AbortError by name, the only thing to match on', async () => {
				// SDK take message from the string + no cause → name only asserted, message + cause are the SDK's own
				hang()
				const caller = new AbortController()
				setTimeout(() => caller.abort('stop'), 50)

				const err = await failure(call({ signal: caller.signal }))

				expect(err.name).to.equal('AbortError')
				expect(caller.signal.reason).to.equal('stop')
			})

			it('a signal that is aborted already: AbortError, nothing is sent', async () => {
				const err = await failure(call({ signal: AbortSignal.abort() }))

				expect(err.name).to.equal('AbortError')
				expect(fake.requests).to.deep.equal([])
			})

			it('a timeoutMs that is not valid: TypeError, nothing is sent', async () => {
				for (const timeoutMs of [0, -1, 1.5, Number.NaN, 2_147_483_648]) {
					const err = await failure(call({ timeoutMs }))

					expect(err).to.be.instanceOf(TypeError)
					expect(err.message).to.equal('Invalid timeoutMs: expected a whole number from 1 to 2147483647')
				}
				expect(fake.requests).to.deep.equal([])
				expect(existsSync(filePath)).to.equal(false)
			})

			it('a signal that is not an AbortSignal: TypeError, nothing is sent', async () => {
				const err = await failure(call({ signal: {} as AbortSignal }))

				expect(err).to.be.instanceOf(TypeError)
				expect(fake.requests).to.deep.equal([])
			})

			it('a call with room to finish is not changed by signal and timeoutMs', async () => {
				const caller = new AbortController()

				await call({ signal: caller.signal, timeoutMs: 10_000 })
				caller.abort()

				expect(fake.requests).to.have.length(1)
			})

			it('hands client.send the command alone when neither is set, and the command + the signal when one is', async () => {
				// args.length, not args[1] === undefined: explicit undefined 2nd arg ≠ no 2nd arg
				const send = sinon.spy(client, 'send')

				await call({})
				await call({ timeoutMs: 10_000 })
				await call({ signal: new AbortController().signal })
				await call({ signal: undefined, timeoutMs: undefined })

				const sent = send.getCalls().map((made) => made.args)
				expect(sent.map((args) => args.length)).to.deep.equal([1, 2, 2, 1])
				expect((sent[1]?.[1] as { abortSignal: AbortSignal }).abortSignal).to.be.instanceOf(AbortSignal)
				expect((sent[2]?.[1] as { abortSignal: AbortSignal }).abortSignal).to.be.instanceOf(AbortSignal)
			})
		})
	}

	describe('headObject', () => {
		it('an absent object is still undefined under a deadline', async () => {
			expect(await headObject(client, { bucket: 'media', key: 'absent', timeoutMs: 10_000 })).to.equal(undefined)
		})

		it('an abort is never read as an absent object', async () => {
			hang()

			const err = await failure(headObject(client, { bucket: 'media', key: 'absent', timeoutMs: 100 }))

			expect(err.name).to.equal('AbortError')
		})
	})

	describe('getObjectToFile', () => {
		it('an abort before the answer opens no file and leaves one that exists as it was', async () => {
			writeFileSync(filePath, 'previous')
			hang()

			const err = await failure(calls['getObjectToFile']!({ timeoutMs: 100 }))

			expect(err.name).to.equal('AbortError')
			expect(readFileSync(filePath, 'utf8')).to.equal('previous')
		})

		it('timeoutMs counts the whole transfer: a body that stalls ends with Error aborted, code ECONNRESET, and the file is removed', async () => {
			stallBody()

			const err = await failure(calls['getObjectToFile']!({ timeoutMs: 200 }))

			expect(err.name).to.equal('Error')
			expect(err.message).to.equal('aborted')
			expect(err.code).to.equal('ECONNRESET')
			expect(existsSync(filePath)).to.equal(false)
		})

		it('signal ends a body that is being read the same way, and the file is removed', async () => {
			stallBody()
			const caller = new AbortController()
			setTimeout(() => caller.abort(), 100)

			const err = await failure(calls['getObjectToFile']!({ signal: caller.signal }))

			expect(err.message).to.equal('aborted')
			expect(err.code).to.equal('ECONNRESET')
			expect(existsSync(filePath)).to.equal(false)
		})

		it('a trickling body is bounded by timeoutMs although the connection is never silent for socketTimeout', async () => {
			// 1 byte every 20 ms → never silent 200 ms. Only timeoutMs can end it
			client.destroy()
			client = createS3Client({
				endpoint: fake.endpoint,
				region: 'auto',
				accessKeyId: 'test',
				secretAccessKey: 'test',
				socketTimeout: 200
			})
			let timer: NodeJS.Timeout | undefined
			fake.override = (_req, res) => {
				res.writeHead(200, { 'content-length': 100 })
				timer = setInterval(() => res.write('x'), 20)
				res.on('close', () => clearInterval(timer))
			}

			const err = await failure(calls['getObjectToFile']!({ timeoutMs: 400 }))

			expect(err.message).to.equal('aborted')
			expect(existsSync(filePath)).to.equal(false)
		})

		it('a download that finishes inside the deadline is written whole', async () => {
			expect(await calls['getObjectToFile']!({ timeoutMs: 10_000 })).to.deep.equal({ size: 10, contentType: 'text/plain' })
			expect(readFileSync(filePath, 'utf8')).to.equal('0123456789')
		})
	})

	describe('putObject with a string body', () => {
		it('an upload that is not answered ends at the deadline and stores nothing', async () => {
			hang()
			fake.objects.clear()

			const err = await failure(putObject(client, { bucket: 'media', key: 'b', body: 'x', contentType: 't', timeoutMs: 100 }))

			expect(err.name).to.equal('AbortError')
			expect(fake.objects.size).to.equal(0)
		})
	})
})
