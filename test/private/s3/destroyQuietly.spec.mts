// destroyQuietly: destroy + one silent 'error' listener kept for good. No fs, no server.
import { destroyQuietly } from '@private/s3/destroyQuietly.mjs'
import { expect } from 'chai'
import { PassThrough } from 'node:stream'

describe('private/s3/destroyQuietly', () => {
	it('destroys the stream', () => {
		const stream = new PassThrough()

		destroyQuietly(stream)

		expect(stream.destroyed).to.equal(true)
	})

	it('keeps exactly one error listener on it, and adds nothing else', () => {
		const stream = new PassThrough()
		const before = stream.eventNames().filter((name) => name !== 'error')

		destroyQuietly(stream)

		expect(stream.listenerCount('error')).to.equal(1)
		expect(stream.eventNames().filter((name) => name !== 'error')).to.deep.equal(before)
	})

	it('an error the stream emits afterwards, more than once, is dropped and throws nowhere', () => {
		// no listener → emit('error') throw. That is the whole point
		const stream = new PassThrough()
		destroyQuietly(stream)

		expect(() => stream.emit('error', new Error('late'))).to.not.throw()
		expect(() => stream.emit('error', new Error('later'))).to.not.throw()
	})

	it('the listener is on before the destroy: an error raised while destroying is dropped too', () => {
		// destroy that emit at once, like a stream whose pending open fail inside destroy. Listener added after → throw
		const stream = new PassThrough()
		stream.destroy = () => {
			stream.emit('error', new Error('while destroying'))
			return stream
		}

		expect(() => destroyQuietly(stream)).to.not.throw()
	})

	it('a stream that is destroyed already is accepted, and is silent afterwards', () => {
		const stream = new PassThrough()
		stream.destroy()

		destroyQuietly(stream)

		expect(() => stream.emit('error', new Error('late'))).to.not.throw()
	})

	it('listeners of the caller stay: it only adds one', () => {
		const stream = new PassThrough()
		const own = () => undefined
		stream.on('error', own)

		destroyQuietly(stream)

		expect(stream.listeners('error')).to.include(own)
		expect(stream.listenerCount('error')).to.equal(2)
	})
})
