import { EventEmitter } from 'node:events'

import { watchClientErrors } from '@private/lib/PostgreSQL/watchClientErrors.mjs'
import { expect } from 'chai'

// EventEmitter = same on / removeListener contract as pg Client
const asClient = (emitter: EventEmitter): Parameters<typeof watchClientErrors>[0] => emitter as never

describe('watchClientErrors', () => {
	it('puts one error listener on the client and takes exactly that one off on stop', () => {
		const emitter = new EventEmitter()
		const other = (): void => undefined
		emitter.on('error', other)
		const watch = watchClientErrors(asClient(emitter))
		expect(emitter.listenerCount('error')).to.equal(2)
		watch.stop()
		// foreign listener survive → stop remove own listener only, not removeAllListeners
		expect(emitter.listeners('error')).to.deep.equal([other])
	})

	it('rejects dropped with the first error the client emits, and the emit does not throw', async () => {
		const emitter = new EventEmitter()
		const watch = watchClientErrors(asClient(emitter))
		const failure = new Error('read ECONNRESET')
		expect(() => emitter.emit('error', failure)).to.not.throw()
		let caught: unknown
		try {
			await watch.dropped
		} catch (error) {
			caught = error
		}
		expect(caught).to.equal(failure)
		watch.stop()
	})

	it('keeps the first error when more follow before stop', async () => {
		const emitter = new EventEmitter()
		const watch = watchClientErrors(asClient(emitter))
		const first = new Error('first')
		emitter.emit('error', first)
		expect(() => emitter.emit('error', new Error('second'))).to.not.throw()
		const caught = await watch.dropped.catch((error: unknown) => error)
		expect(caught).to.equal(first)
		watch.stop()
	})

	it('leaves dropped pending when the client emits nothing', async () => {
		const emitter = new EventEmitter()
		const watch = watchClientErrors(asClient(emitter))
		const state = await Promise.race([watch.dropped.then(() => 'settled'), new Promise((resolve) => setImmediate(() => resolve('pending')))])
		expect(state).to.equal('pending')
		watch.stop()
	})

	it('is off after stop: the client emit throws again, which is the job of the listener of the pool', () => {
		const emitter = new EventEmitter()
		watchClientErrors(asClient(emitter)).stop()
		expect(emitter.listenerCount('error')).to.equal(0)
		expect(() => emitter.emit('error', new Error('late'))).to.throw('late')
	})

	describe('a client that is no EventEmitter', () => {
		const MESSAGE = 'the Client of the driver must be an EventEmitter: it needs on and removeListener'
		// cast: partial client = deliberate invalid input, spec feed fake w/ a member missing
		const partial = (members: object): Parameters<typeof watchClientErrors>[0] => members as never

		it('is refused with a TypeError when it has neither on nor removeListener', () => {
			expect(() => watchClientErrors(partial({})))
				.to.throw(TypeError)
				.with.property('message', MESSAGE)
		})

		it('is refused with a TypeError when it has on but no removeListener, and on is never called', () => {
			// on called first → listener attached that stop can never remove → later bare TypeError at stop, after a live connect
			const attached: string[] = []
			const client = partial({ on: (event: string) => void attached.push(event) })
			expect(() => watchClientErrors(client))
				.to.throw(TypeError)
				.with.property('message', MESSAGE)
			expect(attached).to.deep.equal([])
		})

		it('is refused with a TypeError when it has removeListener but no on', () => {
			expect(() => watchClientErrors(partial({ removeListener: () => undefined })))
				.to.throw(TypeError)
				.with.property('message', MESSAGE)
		})

		it('is refused with a TypeError when on and removeListener are not functions', () => {
			expect(() => watchClientErrors(partial({ on: 'on', removeListener: 'removeListener' })))
				.to.throw(TypeError)
				.with.property('message', MESSAGE)
		})
	})
})
