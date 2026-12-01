// sendFileStream: race send vs stream 'error' / early 'close'. Fake send, real fs streams, no server.
import { ISendOptions } from '@private/s3/abortOptions.mjs'
import { sendFileStream } from '@private/s3/sendFileStream.mjs'
import { expect } from 'chai'
import { once } from 'node:events'
import { createReadStream, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

describe('private/s3/sendFileStream', () => {
	let dir: string
	let file: string

	beforeEach(() => {
		dir = mkdtempSync(path.join(os.tmpdir(), 's3-send-'))
		file = path.join(dir, 'a.bin')
		writeFileSync(file, 'abc')
	})

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true })
	})

	// send that waits: settle by hand. Abort of its signal → rejects AbortError, like the SDK
	const fakeSend = () => {
		const calls: (ISendOptions | undefined)[] = []
		const control: { resolve: () => void; reject: (e: Error) => void } = { resolve: () => {}, reject: () => {} }
		const send = (options: ISendOptions | undefined) => {
			calls.push(options)
			return new Promise<unknown>((resolve, reject) => {
				control.resolve = () => resolve(undefined)
				control.reject = reject
				options?.abortSignal.addEventListener('abort', () => {
					const aborted = new Error('Request aborted')
					aborted.name = 'AbortError'
					reject(aborted)
				})
			})
		}
		return { send, calls, control }
	}

	const failure = async (run: Promise<unknown>) => {
		try {
			await run
		} catch (e) {
			return e as Error
		}
		return expect.fail('expected a rejection')
	}

	// open stream, nobody reads it
	const opened = async () => {
		const body = createReadStream(file)
		await once(body, 'open')
		return body
	}

	const listeners = (body: NodeJS.EventEmitter) => [body.listenerCount('error'), body.listenerCount('close')]
	const nextTick = () => new Promise<void>((resolve) => setImmediate(resolve))

	it('resolves when the send does, and takes its listeners away', async () => {
		const { send, control } = fakeSend()
		const body = await opened()
		const before = listeners(body)

		const run = sendFileStream(send, {}, body)
		expect(listeners(body)).to.deep.equal([before[0]! + 1, before[1]! + 1])
		control.resolve()

		expect(await run).to.equal(undefined)
		expect(listeners(body)).to.deep.equal(before)
		expect(body.destroyed).to.equal(false)
		body.destroy()
	})

	it('hands the send the signal of the caller, and a call that is not stopped by the stream is not aborted', async () => {
		const { send, calls, control } = fakeSend()
		const body = await opened()
		const caller = new AbortController()

		const run = sendFileStream(send, { signal: caller.signal }, body)
		const abortSignal = calls[0]?.abortSignal
		expect(abortSignal).to.be.instanceOf(AbortSignal)
		expect(abortSignal?.aborted).to.equal(false)
		control.resolve()
		await run

		expect(abortSignal?.aborted).to.equal(false)
		body.destroy()
	})

	it('a signal of the caller that aborts aborts the send, and the stream is left to the caller of sendFileStream', async () => {
		const { send, calls } = fakeSend()
		const body = await opened()
		const caller = new AbortController()

		const run = failure(sendFileStream(send, { signal: caller.signal }, body))
		caller.abort()
		const err = await run

		expect(err.name).to.equal('AbortError')
		expect(body.destroyed).to.equal(false)
		expect(calls[0]?.abortSignal.aborted).to.equal(true)
		body.destroy()
	})

	it('passes a rejection of the send on without aborting anything', async () => {
		const { send, calls, control } = fakeSend()
		const body = await opened()
		const before = listeners(body)
		const refusal = new Error('403')

		const run = failure(sendFileStream(send, {}, body))
		control.reject(refusal)

		expect(await run).to.equal(refusal)
		expect(calls[0]?.abortSignal.aborted).to.equal(false)
		expect(listeners(body)).to.deep.equal(before)
		body.destroy()
	})

	it('an error of the stream rejects the call with that very error and aborts the send', async () => {
		const { send, calls } = fakeSend()
		const body = await opened()
		const before = listeners(body)
		const own = Object.assign(new Error('EIO: read failed'), { code: 'EIO' })

		const run = failure(sendFileStream(send, {}, body))
		body.destroy(own)

		expect(await run).to.equal(own)
		expect(calls[0]?.abortSignal.aborted).to.equal(true)
		expect(listeners(body)).to.deep.equal(before)
	})

	it('a stream that closes before its end, with no error, rejects the call and aborts the send', async () => {
		const { send, calls } = fakeSend()
		const body = await opened()
		const before = listeners(body)

		const run = failure(sendFileStream(send, {}, body))
		body.destroy()
		const err = await run

		expect(err.message).to.equal('The file stream was closed before it was read to its end')
		expect(calls[0]?.abortSignal.aborted).to.equal(true)
		expect(listeners(body)).to.deep.equal(before)
	})

	it('a stream that was read to its end and closed is not a failure: the answer decides', async () => {
		const { send, calls, control } = fakeSend()
		const body = await opened()

		const run = sendFileStream(send, {}, body)
		body.resume()
		await once(body, 'close')
		expect(body.readableEnded).to.equal(true)
		expect(calls[0]?.abortSignal.aborted).to.equal(false)
		control.resolve()

		expect(await run).to.equal(undefined)
	})

	it('the rejection of the send that lost the race is never unhandled', async () => {
		const { send } = fakeSend()
		const body = await opened()
		const unhandled: unknown[] = []
		const record = (reason: unknown) => unhandled.push(reason)
		process.on('unhandledRejection', record)

		try {
			const run = failure(sendFileStream(send, {}, body))
			body.destroy(new Error('own'))
			await run
			await nextTick()
			await nextTick()
		} finally {
			process.off('unhandledRejection', record)
		}

		expect(unhandled).to.deep.equal([])
	})

	it('a failure of the stream that comes after the send had won is not unhandled either', async () => {
		// send won, 'error' listener still on → `failed` reject AFTER the race is decided. Only the subscription of
		// Promise.race on `failed` keep that rejection handled
		const { send, control } = fakeSend()
		const body = await opened()
		const unhandled: unknown[] = []
		const record = (reason: unknown) => unhandled.push(reason)
		process.on('unhandledRejection', record)

		try {
			const run = sendFileStream(send, {}, body)
			control.resolve()
			body.emit('error', new Error('late'))
			await run
			await nextTick()
			await nextTick()
		} finally {
			process.off('unhandledRejection', record)
		}

		expect(unhandled).to.deep.equal([])
		body.destroy()
	})

	it('refuses a stream that was destroyed, with nothing sent', async () => {
		const { send, calls } = fakeSend()
		const body = await opened()
		body.destroy()

		const err = await failure(sendFileStream(send, {}, body))

		expect(err.message).to.equal('The file stream was destroyed or read to its end before the call')
		expect(calls).to.deep.equal([])
	})

	it('refuses a stream that was destroyed with an error by giving that error, with nothing sent', async () => {
		const { send, calls } = fakeSend()
		const body = await opened()
		const own = new Error('first failure')
		body.on('error', () => {})
		body.destroy(own)

		expect(await failure(sendFileStream(send, {}, body))).to.equal(own)
		expect(calls).to.deep.equal([])
	})

	it('refuses a stream that was read to its end but is not destroyed, with nothing sent', async () => {
		const { send, calls } = fakeSend()
		const body = createReadStream(file, { autoClose: false })
		body.resume()
		await once(body, 'end')
		expect(body.destroyed).to.equal(false)

		const err = await failure(sendFileStream(send, {}, body))

		expect(err.message).to.equal('The file stream was destroyed or read to its end before the call')
		expect(calls).to.deep.equal([])
		body.destroy()
	})

	it('refuses a timeoutMs that is not valid before it watches the stream, and sends nothing', async () => {
		const { send, calls } = fakeSend()
		const body = await opened()
		const before = listeners(body)

		const err = await failure(sendFileStream(send, { timeoutMs: 0 }, body))

		expect(err).to.be.instanceOf(TypeError)
		expect(err.message).to.equal('Invalid timeoutMs: expected a whole number from 1 to 2147483647')
		expect(calls).to.deep.equal([])
		expect(listeners(body)).to.deep.equal(before)
		body.destroy()
	})

	it('a timeoutMs that is not valid wins over a stream that was destroyed', async () => {
		const { send } = fakeSend()
		const body = await opened()
		body.destroy()

		expect(await failure(sendFileStream(send, { timeoutMs: -5 }, body))).to.be.instanceOf(TypeError)
	})

	it('the timeoutMs of the call aborts the send', async () => {
		const { send, calls } = fakeSend()
		const body = await opened()

		const err = await failure(sendFileStream(send, { timeoutMs: 20 }, body))

		expect(err.name).to.equal('AbortError')
		expect(calls[0]?.abortSignal.aborted).to.equal(true)
		body.destroy()
	})
})
