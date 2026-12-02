/**
 * Tests for private/dataSources/redisShutdown.mts
 *
 * Peer range `redis <7` allow 4.x, 5.x, 6.x. 4.x has NEITHER `close` NOR `destroy`: only `quit` (graceful) + `disconnect` (forced).
 * Fakes shaped like each major (read from @redis/client sources: 1.6.1 = redis 4.7.x; 5.x + 6.x = close/destroy + deprecated
 * quit/disconnect). Real singleton path: test/dataSources/Redis.spec.mts.
 */
import { closeRedisClient, destroyRedisClient, type IRedisShutdown } from '@private/dataSources/redisShutdown.mjs'
import { expect } from 'chai'
import sinon from 'sinon'

// 4.x: quit + disconnect only
const client4 = () => {
	const quit = sinon.stub().resolves('OK')
	const disconnect = sinon.stub().resolves()
	return { client: { quit, disconnect } as IRedisShutdown, quit, disconnect }
}

// 5.x / 6.x: close + destroy, old names kept as deprecated aliases
const client56 = () => {
	const close = sinon.stub().resolves()
	const destroy = sinon.stub().returns(undefined)
	const quit = sinon.stub().resolves('OK')
	const disconnect = sinon.stub().resolves()
	return { client: { close, destroy, quit, disconnect } as IRedisShutdown, close, destroy, quit, disconnect }
}

describe('private/dataSources/redisShutdown', () => {
	afterEach(() => {
		sinon.restore()
	})

	describe('closeRedisClient', () => {
		it('5.x / 6.x shape: close, once; the deprecated quit is left alone', async () => {
			const { client, close, quit, disconnect, destroy } = client56()

			await closeRedisClient(client)

			expect(close.calledOnce).to.equal(true)
			expect(quit.called).to.equal(false)
			expect(disconnect.called).to.equal(false)
			expect(destroy.called).to.equal(false)
		})

		it('4.x shape (no close): quit, once, graceful, never disconnect', async () => {
			const { client, quit, disconnect } = client4()

			await closeRedisClient(client)

			expect(quit.calledOnce).to.equal(true)
			expect(disconnect.called).to.equal(false)
		})

		it('calls the method on the client: `this` is the client', async () => {
			// real clients read private state through `this` → a detached call fail
			const owner: IRedisShutdown & { seen?: unknown } = {
				quit: async () => undefined,
				disconnect: async () => undefined,
				close(this: { seen?: unknown }) {
					this.seen = this
					return Promise.resolve()
				}
			}

			await closeRedisClient(owner)

			expect(owner.seen).to.equal(owner)
		})

		it('calls quit on the client too', async () => {
			const owner: IRedisShutdown & { seen?: unknown } = {
				disconnect: async () => undefined,
				quit(this: { seen?: unknown }) {
					this.seen = this
					return Promise.resolve()
				}
			}

			await closeRedisClient(owner)

			expect(owner.seen).to.equal(owner)
		})

		it('passes the rejection of close on', async () => {
			const { client, close } = client56()
			const cause = new Error('The client is closed')
			close.rejects(cause)

			let caught: unknown
			try {
				await closeRedisClient(client)
			} catch (e) {
				caught = e
			}

			expect(caught).to.equal(cause)
		})

		it('passes the rejection of quit on (4.x answer a closed client with the same text)', async () => {
			const { client, quit } = client4()
			const cause = new Error('The client is closed')
			quit.rejects(cause)

			let caught: unknown
			try {
				await closeRedisClient(client)
			} catch (e) {
				caught = e
			}

			expect(caught).to.equal(cause)
		})
	})

	describe('destroyRedisClient', () => {
		it('5.x / 6.x shape: destroy, once, forced; neither quit nor disconnect', async () => {
			const { client, destroy, quit, disconnect, close } = client56()

			await destroyRedisClient(client)

			expect(destroy.calledOnce).to.equal(true)
			expect(disconnect.called).to.equal(false)
			expect(quit.called, 'a quit would queue behind a connect that never ends').to.equal(false)
			expect(close.called).to.equal(false)
		})

		it('4.x shape (no destroy): disconnect, once, forced; never quit', async () => {
			const { client, disconnect, quit } = client4()

			await destroyRedisClient(client)

			expect(disconnect.calledOnce).to.equal(true)
			expect(quit.called, 'a quit would queue behind a connect that never ends').to.equal(false)
		})

		it('waits for the disconnect of a 4.x client', async () => {
			let finished = false
			const client: IRedisShutdown = {
				quit: async () => undefined,
				disconnect: async () => {
					await new Promise((resolve) => setImmediate(resolve))
					finished = true
				}
			}

			await destroyRedisClient(client)

			expect(finished).to.equal(true)
		})

		it('calls destroy and disconnect on the client: `this` is the client', async () => {
			const withDestroy: IRedisShutdown & { seen?: unknown } = {
				quit: async () => undefined,
				disconnect: async () => undefined,
				destroy(this: { seen?: unknown }) {
					this.seen = this
				}
			}
			const withDisconnect: IRedisShutdown & { seen?: unknown } = {
				quit: async () => undefined,
				disconnect(this: { seen?: unknown }) {
					this.seen = this
					return Promise.resolve()
				}
			}

			await destroyRedisClient(withDestroy)
			await destroyRedisClient(withDisconnect)

			expect(withDestroy.seen).to.equal(withDestroy)
			expect(withDisconnect.seen).to.equal(withDisconnect)
		})

		it('never throws: a destroy that throws is logged with its cause, and nothing else', async () => {
			// client already closed refuse destroy (ClientClosedError). Caller still owe a report + a shutdown object.
			const error = sinon.stub(console, 'error')
			const { client, destroy } = client56()
			destroy.throws(new Error('The client is closed'))

			await destroyRedisClient(client)

			expect(error.args).to.deep.equal([['[Redis] Error while dropping the connection', 'The client is closed']])
		})

		it('never throws: a disconnect that rejects is logged with its cause', async () => {
			const error = sinon.stub(console, 'error')
			const { client, disconnect } = client4()
			disconnect.rejects(new Error('The client is closed'))

			await destroyRedisClient(client)

			expect(error.args).to.deep.equal([['[Redis] Error while dropping the connection', 'The client is closed']])
		})

		it('logs a fixed placeholder, never the value, for a failure that is no Error', async () => {
			const error = sinon.stub(console, 'error')
			const { client, destroy } = client56()
			destroy.throws({ socket: { password: 'hunter2' } })

			await destroyRedisClient(client)

			expect(error.args).to.deep.equal([['[Redis] Error while dropping the connection', 'not an Error']])
		})

		it('logs nothing when the client is dropped cleanly', async () => {
			const error = sinon.stub(console, 'error')
			const { client } = client56()

			await destroyRedisClient(client)

			expect(error.called).to.equal(false)
		})
	})
})
