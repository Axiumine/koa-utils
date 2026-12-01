import { destroySource } from '@private/files/destroySource.mjs'
import { expect } from 'chai'
import { PassThrough } from 'node:stream'

describe('private/files/destroySource', () => {
	it('destroys a stream that has destroy()', () => {
		const stream = new PassThrough()

		destroySource(stream)

		expect(stream.destroyed).to.equal(true)
	})

	it('calls destroy() on the stream itself, `this` kept', () => {
		// detached call → `this` lost → destroy() of a real stream throw or hit wrong object
		const stream = new PassThrough()
		let receiver: unknown
		const destroy = stream.destroy.bind(stream)
		Object.defineProperty(stream, 'destroy', {
			value: function (this: unknown) {
				receiver = this
				return destroy()
			},
			configurable: true
		})

		destroySource(stream)

		expect(receiver).to.equal(stream)
	})

	it('leaves a stream without destroy() alone, no throw', () => {
		// legacy stream: type NodeJS.ReadableStream allow it
		const stream = new PassThrough()
		Object.defineProperty(stream, 'destroy', { value: undefined, configurable: true })

		expect(() => destroySource(stream)).to.not.throw()
		expect(stream.destroyed).to.equal(false)
	})
})
