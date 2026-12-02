/**
 * Tests for private/files/scanSockets.mts
 *
 * Fake scanner = obj w/ `_initSocket` → full control of timing. 2 ways a socket reach the scan: (1) channel `net.client.socket`
 * = factory open REAL socket (`dial`: net / tls) sync in the call; (2) answer of factory = `new net.Socket()` (`destroy()` set
 * `destroyed`, no server needed) or a promise settled by hand. Late-connect spec = real server started AFTER scan ended.
 * Real `clamscan` guard + wire specs (full accept queue) → `uploadClamd.spec.mts`.
 */
import { createScanSockets } from '@private/files/scanSockets.mjs'
import { expect } from 'chai'
import NodeClam from 'clamscan'
import { once } from 'node:events'
import diagnostics from 'node:diagnostics_channel'
import net from 'node:net'
import tls from 'node:tls'
import sinon from 'sinon'

type TFactory = (label: string) => Promise<net.Socket>

// cast: `_initSocket` private in types of `clamscan` → read by name, same as src
const factoryOf = (scanner: object) => (scanner as { _initSocket: TFactory })._initSocket

// promise settled by hand → scan stays "running" until spec say so
const deferred = <T,>() => {
	let resolve!: (value: T) => void
	let reject!: (reason: unknown) => void
	const promise = new Promise<T>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

// factory that never answer: socket reach the scan by channel only
const never = () => new Promise<net.Socket>(() => undefined)

const tick = () => new Promise((resolve) => setImmediate(resolve))
const noop = () => undefined

describe('scanSockets', () => {
	// real server: accept + hold → target of `dial`
	let server: net.Server
	let port: number
	const held = new Set<net.Socket>()
	let dialed: net.Socket[] = []

	// real client socket, made sync = what `clamscan` do inside `_initSocket`. 'error' swallowed (tls vs plain server fail handshake)
	// `listen` false = no 'error' listener at all (scanner that open its socket some other way), net only
	const dial = (via: 'net' | 'tls' = 'net', listen = true) => {
		const socket =
			via === 'net'
				? net.createConnection({ port, host: '127.0.0.1' })
				: tls.connect({ port, host: '127.0.0.1', rejectUnauthorized: false })
		if (listen) socket.on('error', noop)
		dialed.push(socket)
		return socket
	}

	// scan that run `inside` and give up in the SAME tick (rejection, as the deadline of `scanVirus`) → sockets of the call still connecting
	const giveUp = (sockets: ReturnType<typeof createScanSockets>, inside: () => void) =>
		sockets
			.closing(() => {
				inside()
				return Promise.reject(new Error('ClamAV did not answer in 300 ms'))
			})
			.catch(noop)

	// 'error' events of a socket, as messages, + promise of its 'close' (`events.once` reject on 'error')
	const watching = (socket: net.Socket) => {
		const errors: string[] = []
		socket.on('error', (e: Error) => errors.push(e.message))
		const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()))
		return { errors, closed }
	}

	before(async () => {
		server = net.createServer((connection) => {
			held.add(connection)
			connection.on('error', noop)
		})
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
		port = (server.address() as net.AddressInfo).port
	})

	after(async () => {
		for (const connection of held) connection.destroy()
		await new Promise((resolve) => server.close(resolve))
	})

	afterEach(() => {
		sinon.restore()
		for (const socket of dialed) socket.destroy()
		dialed = []
	})

	describe('what the installed packages give', () => {
		// SECURITY guard: `clamscan` bump drop / rename `_initSocket` → wrap skipped → socket leak back, only warn says so. Red here = read `scanSockets.mts` + docs before touch
		it('SECURITY: _initSocket is still a function on the prototype of clamscan, so the scan can close its sockets', () => {
			expect(typeof (NodeClam.prototype as unknown as Record<string, unknown>)['_initSocket']).to.equal('function')
		})

		// SECURITY guard: no channel / no event for tls → socket still connecting at deadline never seen, leak back silent. Red here = read `scanSockets.mts`
		it('SECURITY: Node announces a net and a tls client socket on net.client.socket, sync, as they are created', () => {
			const announced: unknown[] = []
			const listener = (message: unknown) => announced.push((message as { socket: unknown }).socket)
			diagnostics.subscribe('net.client.socket', listener)
			try {
				const plain = dial('net')
				const secure = dial('tls')

				expect(announced).to.have.length(2)
				expect(announced[0]).to.equal(plain)
				expect(announced[1]).to.equal(secure)
			} finally {
				diagnostics.unsubscribe('net.client.socket', listener)
			}
		})
	})

	describe('watch', () => {
		it('hands the call on to the original factory with the same arguments and the scanner as this', async () => {
			const seen: unknown[] = []
			const socket = new net.Socket()
			const scanner = {
				tag: 'scanner',
				_initSocket(this: { tag: string }, label: string) {
					seen.push(this.tag, label)
					return Promise.resolve(socket)
				}
			}
			createScanSockets().watch(scanner)

			const answered = await factoryOf(scanner)('isInfected')

			expect(seen).to.deep.equal(['scanner', 'isInfected'])
			expect(answered).to.equal(socket)
		})

		// call from test body = outside the async context of the scan, while the scan REALLY run (held) → global "current scan" would take it
		it('a call outside any scan answers the socket and never closes it, while a scan runs', async () => {
			const sockets = createScanSockets()
			const socket = new net.Socket()
			const scanner = { _initSocket: () => Promise.resolve(socket) }
			sockets.watch(scanner)
			const end = deferred<void>()
			const scan = sockets.closing(() => end.promise)

			const answered = await factoryOf(scanner)('ping')
			await tick()
			end.resolve()
			await scan

			expect(answered).to.equal(socket)
			expect(socket.destroyed, 'the init ping is not a scan').to.equal(false)
		})

		it('a real socket opened by a call outside any scan is not taken, not even by a scan that runs meanwhile', async () => {
			const sockets = createScanSockets()
			let ping!: net.Socket
			const scanner = {
				_initSocket: () => {
					ping = dial()
					return never()
				}
			}
			sockets.watch(scanner)
			const end = deferred<void>()
			const scan = sockets.closing(() => end.promise)

			void factoryOf(scanner)('ping')
			await tick()
			end.resolve()
			await scan

			expect(ping.destroyed, 'the init ping is not a scan').to.equal(false)
		})

		it('a failure of the factory reaches the caller as it is', async () => {
			const sockets = createScanSockets()
			const failure = new Error('connect ECONNREFUSED')
			const scanner = { _initSocket: () => Promise.reject(failure) }
			sockets.watch(scanner)

			let err: unknown
			await sockets.closing(() => factoryOf(scanner)('x')).catch((e: unknown) => (err = e))

			expect(err).to.equal(failure)
		})

		it('a factory that throws at once rejects the call and does not leave the scan open for sockets of others', async () => {
			const sockets = createScanSockets()
			const failure = new Error('no socket')
			const scanner = {
				_initSocket: () => {
					throw failure
				}
			}
			sockets.watch(scanner)
			let err: unknown
			let other!: net.Socket

			await sockets.closing(async () => {
				await factoryOf(scanner)('x').catch((e: unknown) => (err = e))
				other = dial()
			})

			expect(err).to.equal(failure)
			expect(other.destroyed, 'opened by something else, after the call').to.equal(false)
		})

		describe('the channel', () => {
			it('is not subscribed to before a scanner with a factory is wrapped', () => {
				sinon.stub(console, 'warn')
				const subscribe = sinon.spy(diagnostics, 'subscribe')

				const sockets = createScanSockets()
				sockets.watch({})

				expect(subscribe.called).to.equal(false)
			})

			it('is subscribed to once, as net.client.socket, however many scanners are wrapped', () => {
				const subscribe = sinon.spy(diagnostics, 'subscribe')
				const sockets = createScanSockets()

				sockets.watch({ _initSocket: () => never() })
				sockets.watch({ _initSocket: () => never() })

				expect(subscribe.callCount).to.equal(1)
				expect(subscribe.args[0]?.[0]).to.equal('net.client.socket')
			})
		})

		describe('without a factory', () => {
			let warn: sinon.SinonStub

			beforeEach(() => {
				warn = sinon.stub(console, 'warn')
			})

			for (const [what, scanner] of [
				['no member', {}],
				['a member that is not a function', { _initSocket: 'socket' }]
			] as const) {
				it(`${what}: the scanner is left as it is and watch does not throw`, () => {
					const before = { ...scanner }

					createScanSockets().watch(scanner)

					expect(scanner).to.deep.equal(before)
				})
			}

			// `init` of clamscan resolved with something that is no object → warn path, not a TypeError from `Reflect.get`
			for (const [what, value] of [
				['undefined', undefined],
				['null', null],
				['a string', 'scanner'],
				['a number', 5]
			] as const) {
				it(`a scanner that is ${what}: warns and does not throw`, () => {
					createScanSockets().watch(value)

					expect(warn.callCount).to.equal(1)
				})
			}

			it('warns once per function built, not once per call, with the whole text', () => {
				const sockets = createScanSockets()

				sockets.watch({})
				sockets.watch({})
				sockets.watch({ _initSocket: 1 })

				// whole text: each half of the message is its own literal in src
				expect(warn.args).to.deep.equal([
					[
						'The installed `clamscan` has no `_initSocket` method, so a virus scan that gives up at its deadline cannot close its socket: ' +
							'one descriptor stays open per such scan until the daemon closes it. Use a `clamscan` that has it (2.4.0 does), and watch the descriptors of the process.'
					]
				])
			})

			it('each function built has its own flag', () => {
				createScanSockets().watch({})
				createScanSockets().watch({})

				expect(warn.callCount).to.equal(2)
			})

			it('a scan on such a scanner runs and answers as before', async () => {
				const sockets = createScanSockets()
				sockets.watch({})

				expect(await sockets.closing(() => Promise.resolve('verdict'))).to.equal('verdict')
			})
		})

		it('does not warn when the factory is there', () => {
			const warn = sinon.stub(console, 'warn')

			createScanSockets().watch({ _initSocket: () => Promise.resolve(new net.Socket()) })

			expect(warn.called).to.equal(false)
		})
	})

	describe('closing', () => {
		it('answers what the scan answers', async () => {
			expect(await createScanSockets().closing(() => Promise.resolve(42))).to.equal(42)
		})

		it('rejects with what the scan rejects with', async () => {
			const failure = new Error('scan failed')
			let err: unknown

			await createScanSockets()
				.closing(() => Promise.reject(failure))
				.catch((e: unknown) => (err = e))

			expect(err).to.equal(failure)
		})

		for (const outcome of ['answers', 'rejects'] as const) {
			it(`SECURITY: every socket the scan opened is destroyed once it ${outcome}, and not before`, async () => {
				const sockets = createScanSockets()
				const opened = [new net.Socket(), new net.Socket()]
				const queue = [...opened]
				const scanner = { _initSocket: () => Promise.resolve(queue.shift() as net.Socket) }
				sockets.watch(scanner)
				const end = deferred<string>()

				const scan = sockets
					.closing(async () => {
						await factoryOf(scanner)('a')
						await factoryOf(scanner)('b')
						return end.promise
					})
					.catch(() => 'refused')
				await tick()

				expect(opened.map((socket) => socket.destroyed), 'still running: both open').to.deep.equal([false, false])
				if (outcome === 'answers') end.resolve('verdict')
				else end.reject(new Error('deadline'))
				await scan

				expect(opened.map((socket) => socket.destroyed)).to.deep.equal([true, true])
			})
		}

		it('a socket opened later in the scan, after an await and a timer, still belongs to it', async () => {
			const sockets = createScanSockets()
			const socket = new net.Socket()
			const scanner = { _initSocket: () => Promise.resolve(socket) }
			sockets.watch(scanner)

			await sockets.closing(async () => {
				await new Promise((resolve) => setTimeout(resolve, 5))
				await Promise.resolve()
				await factoryOf(scanner)('late in the scan')
			})

			expect(socket.destroyed).to.equal(true)
		})

		// scan 1st, other 2nd, each open its socket AFTER an await while the other still run → only per-call store tell them apart
		for (const via of ['the channel', 'the answer of the factory'] as const) {
			it(`SECURITY: two scans at once close their own sockets only (taken by ${via})`, async () => {
				const sockets = createScanSockets()
				const made: net.Socket[] = []
				const scanner = {
					_initSocket: () => {
						const socket = via === 'the channel' ? dial() : new net.Socket()
						made.push(socket)
						return via === 'the channel' ? never() : Promise.resolve(socket)
					}
				}
				sockets.watch(scanner)
				const holdSecond = deferred<void>()

				const one = sockets.closing(async () => {
					await tick()
					void factoryOf(scanner)('one')
				})
				const two = sockets.closing(async () => {
					await tick()
					void factoryOf(scanner)('two')
					await holdSecond.promise
				})
				await one
				await tick()

				expect(made).to.have.length(2)
				expect(made[0]?.destroyed, 'the scan that ended closed its socket').to.equal(true)
				expect(made[1]?.destroyed, 'the scan that runs still has its socket').to.equal(false)
				holdSecond.resolve()
				await two
				expect(made[1]?.destroyed).to.equal(true)
			})
		}

		// server that accepts late = scan gave up at deadline BEFORE the connection came. Server start after the scan ended
		it('SECURITY: a socket that connects after the scan ended is destroyed as soon as it is handed over', async () => {
			const sockets = createScanSockets()
			const connecting = deferred<net.Socket>()
			const scanner = { _initSocket: () => connecting.promise }
			sockets.watch(scanner)
			let handOver!: Promise<net.Socket>

			await sockets
				.closing(() => {
					handOver = factoryOf(scanner)('scanFile')
					return Promise.reject(new Error('ClamAV did not answer in 300 ms'))
				})
				.catch(() => undefined)

			const accepted = deferred<net.Socket>()
			const late = net.createServer((connection) => accepted.resolve(connection))
			await new Promise<void>((resolve) => late.listen(0, '127.0.0.1', resolve))
			try {
				const client = net.connect({ port: (late.address() as net.AddressInfo).port, host: '127.0.0.1' })
				await once(client, 'connect')
				const served = await accepted.promise
				const gone = once(served, 'close')
				connecting.resolve(client)

				const handed = await handOver

				expect(handed, 'the scanner still gets its socket').to.equal(client)
				expect(handed.destroyed).to.equal(true)
				await gone
			} finally {
				await new Promise((resolve) => late.close(resolve))
			}
		})

		describe('a socket the factory opened and has not answered with yet', () => {
			for (const via of ['net', 'tls'] as const) {
				// the bug: `clamscan` answer only on 'connect', so a socket still connecting at the deadline was never seen
				it(`SECURITY: ${via}: it is destroyed with the scan, though the factory never answers, and not before`, async () => {
					const sockets = createScanSockets()
					let opened!: net.Socket
					let connectingAtOpen = false
					const scanner = {
						_initSocket: () => {
							opened = dial(via)
							connectingAtOpen = opened.connecting
							return never()
						}
					}
					sockets.watch(scanner)
					let stillOpen = false
					let watched!: ReturnType<typeof watching>

					// gives up in the same tick as the call: loopback connect cannot finish before → socket still connecting at the end
					await giveUp(sockets, () => {
						void factoryOf(scanner)('scanFile')
						stillOpen = !opened.destroyed
						watched = watching(opened)
					})
					await watched.closed
					const { errors } = watched

					expect(connectingAtOpen, 'it was not connected yet when the factory made it').to.equal(true)
					expect(stillOpen, 'the scan still ran').to.equal(true)
					expect(opened.destroyed).to.equal(true)
					// `clamscan` settle `_initSocket` (and so free the read stream of the file) only through 'error': 'close' alone leave it pending
					expect(errors, 'destroyed with an error, since it was still connecting').to.deep.equal(['The virus scan is over'])
				})
			}

			it('SECURITY: a socket still connecting with no error listener at all gets one, so the error does not crash the process', async () => {
				const sockets = createScanSockets()
				let bare!: net.Socket
				const scanner = {
					_initSocket: () => {
						bare = dial('net', false)
						return never()
					}
				}
				sockets.watch(scanner)
				let closed!: Promise<void>
				let onceSpy!: sinon.SinonSpy

				await giveUp(sockets, () => {
					void factoryOf(scanner)('scanFile')
					closed = new Promise<void>((resolve) => bare.once('close', () => resolve()))
					onceSpy = sinon.spy(bare, 'once')
				})
				await closed

				expect(bare.destroyed).to.equal(true)
				expect(onceSpy.args.filter(([event]) => event === 'error'), 'one empty listener, added before the destroy').to.have.length(1)
			})

			it('a socket still connecting that has an error listener of its own (the one of clamscan) gets no other', async () => {
				const sockets = createScanSockets()
				let own!: net.Socket
				const scanner = {
					_initSocket: () => {
						own = dial()
						return never()
					}
				}
				sockets.watch(scanner)
				let closed!: Promise<void>
				let onceSpy!: sinon.SinonSpy

				await giveUp(sockets, () => {
					void factoryOf(scanner)('scanFile')
					closed = watching(own).closed
					onceSpy = sinon.spy(own, 'once')
				})
				await closed

				expect(onceSpy.args.filter(([event]) => event === 'error')).to.have.length(0)
			})

			it('a socket that is connected is destroyed without an error, so clamscan has nothing to report', async () => {
				const sockets = createScanSockets()
				const connected = dial()
				await once(connected, 'connect')
				const { errors, closed } = watching(connected)
				const scanner = { _initSocket: () => Promise.resolve(connected) }
				sockets.watch(scanner)

				await sockets.closing(async () => {
					await factoryOf(scanner)('scanFile')
				})
				await closed

				expect(connected.destroyed).to.equal(true)
				expect(errors).to.deep.equal([])
			})

			it('SECURITY: a socket handed over after the scan ended, still connecting, is destroyed with an error', async () => {
				const sockets = createScanSockets()
				const connecting = deferred<net.Socket>()
				const scanner = { _initSocket: () => connecting.promise }
				sockets.watch(scanner)
				let handOver!: Promise<net.Socket>
				await sockets
					.closing(() => {
						handOver = factoryOf(scanner)('scanFile')
						return Promise.reject(new Error('ClamAV did not answer in 300 ms'))
					})
					.catch(noop)
				const slow = dial()
				const { errors, closed } = watching(slow)

				connecting.resolve(slow)
				await handOver
				await closed

				expect(slow.destroyed).to.equal(true)
				expect(errors).to.deep.equal(['The virus scan is over'])
			})

			it('a socket that anything else opens in the scan is left alone: before, after and later than the call', async () => {
				const sockets = createScanSockets()
				const others: net.Socket[] = []
				let mine!: net.Socket
				const scanner = {
					_initSocket: () => {
						mine = dial()
						return never()
					}
				}
				sockets.watch(scanner)

				await sockets.closing(async () => {
					others.push(dial())
					void factoryOf(scanner)('scanFile')
					// same tick, right after the call returned
					others.push(dial())
					await tick()
					others.push(dial())
				})

				expect(mine.destroyed).to.equal(true)
				expect(others.map((other) => other.destroyed)).to.deep.equal([false, false, false])
			})

			// call made from a timer of the scan, after the scan was given up: Node is inside `connect()` when it announces the socket
			for (const via of ['net', 'tls'] as const) {
				it(`SECURITY: ${via}: a call that comes after the scan ended gets its socket destroyed, once Node is done connecting it`, async () => {
					const sockets = createScanSockets()
					let late!: net.Socket
					const scanner = {
						_initSocket: () => {
							late = dial(via)
							return never()
						}
					}
					sockets.watch(scanner)
					let watched!: ReturnType<typeof watching>

					await sockets.closing(() => {
						setTimeout(() => {
							void factoryOf(scanner)('after the deadline')
							watched = watching(late)
						}, 10)
						return Promise.resolve('given up')
					})
					await new Promise((resolve) => setTimeout(resolve, 60))

					expect(late.destroyed, 'a socket destroyed inside connect() is revived by it, or crashes tls').to.equal(true)
					expect(watched.errors, 'still connecting: destroyed with an error').to.deep.equal(['The virus scan is over'])
				})
			}
		})
	})
})
