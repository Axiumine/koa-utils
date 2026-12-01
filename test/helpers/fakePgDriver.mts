import { EventEmitter } from 'node:events'

import type { IDbDriver } from '@lib/PostgreSQL/pool/IDbDriver.mjs'

// fake node-postgres module for createPool specs. No socket, no server. Follow real contract where factory touch it:
// Pool take options obj (Client, types, settings), new Client(options) have connect (promise OR callback), query, end.
// pool = EventEmitter, throw 'error' event nobody listen to

// step that never settle
export const HANG = Symbol('hang')
// SHOW timezone answer with no row
export const NO_ROW = Symbol('no row')

export interface IScript {
	// 'ok' | HANG | value to reject connect with. { error } wrap reject value → non-Error reject possible
	connect: 'ok' | typeof HANG | { error: unknown }
	// SHOW timezone answer: zone name | NO_ROW | HANG | { error } to reject with
	timeZone: string | typeof NO_ROW | typeof HANG | { error: unknown }
	// end() answer: resolve | reject (exercise .catch arrow in factory) | never settle (factory must not await it)
	end: 'ok' | 'reject' | typeof HANG
	// client.connection: real pg always have connection.stream. 'none' → no connection member, 'no stream' → connection w/o stream
	connection: 'stream' | 'no stream' | 'none'
	// new Client(options): 'ok' | { error } → ctor throw it (real pg: unreadable sslrootcert → ENOENT out of ctor)
	construct: 'ok' | { error: unknown }
	// pool.connect() queue: 'ok' | 'timeout' → driver queue timer ran out, plain Error, no client built
	queue: 'ok' | 'timeout'
}

interface IFakeClientRecord {
	ended: number
	// stream.destroy() calls
	destroyed: number
	// the client itself, to emit 'error' on it
	readonly emitter: EventEmitter
	readonly options: Record<string, unknown>
}

export interface IFakeWorld {
	script: IScript
	// every client any pool made, in order
	clients: IFakeClientRecord[]
	// every options obj any pool got, in order
	poolOptions: Record<string, unknown>[]
	// statements clients were asked to run
	statements: string[]
	// calls of FakePool._pulseQueue
	pulses: number
}

export function newWorld(script: Partial<IScript> = {}): IFakeWorld {
	return {
		script: { connect: 'ok', timeZone: 'UTC', end: 'ok', connection: 'stream', construct: 'ok', queue: 'ok', ...script },
		clients: [],
		poolOptions: [],
		statements: [],
		pulses: 0
	}
}

// text of the plain Error pg-pool gives a request whose queue timer ran out. Spec of real driver pin it vs installed pg-pool
export const DRIVER_QUEUE_TIMEOUT = 'timeout exceeded when trying to connect'

type TConnectCallback = (error?: Error | null) => void
type TPoolCallback = (error?: Error | null, client?: unknown, done?: () => void) => void
type TClientClass = new (config: Record<string, unknown>) => { connect: (callback?: TConnectCallback) => unknown }

export class FakePool extends EventEmitter {
	readonly options: Record<string, unknown>
	readonly world: IFakeWorld
	constructor(options: Record<string, unknown>, world: IFakeWorld) {
		super()
		this.options = options
		this.world = world
	}

	// model of pg-pool connect(): queue timer first (plain Error, async), then new Client(options) INSIDE connect → a ctor throw
	// leaves connect sync, as newClient does. Promise form w/o callback, callback form (error, client, done) as pool.query use it
	connect(): Promise<unknown>
	connect(callback: TPoolCallback): undefined
	connect(callback?: TPoolCallback): Promise<unknown> | undefined {
		if (this.world.script.queue === 'timeout') {
			const timeout = new Error(DRIVER_QUEUE_TIMEOUT)
			if (callback === undefined) return Promise.reject(timeout)
			queueMicrotask(() => {
				callback(timeout)
			})
			return undefined
		}
		// same as pg-pool: `cb ? callback : promise`, request = PendingItem, newClient called sync inside connect
		if (callback) {
			this.newClient({ callback })
			return undefined
		}
		let resolve: (client: unknown) => void = () => undefined
		let reject: (error: Error) => void = () => undefined
		const result = new Promise<unknown>((res, rej) => {
			resolve = res
			reject = rej
		})
		this.newClient({
			callback: (error, client) => {
				if (error) reject(error)
				else resolve(client)
			}
		})
		return result
	}

	// model of pg-pool newClient: client built FIRST (ctor throw leave sync, nothing registered), then connect → answer item.
	// Item answered with (error, client, release), release = noop on failure
	newClient(pendingItem: { callback: TPoolCallback; timedOut?: boolean }): void {
		const Client = this.options['Client'] as TClientClass
		const client = new Client(this.options)
		client.connect((error) => {
			if (pendingItem.timedOut) return
			if (error) pendingItem.callback(error, undefined, () => undefined)
			else pendingItem.callback(undefined, client, () => undefined)
		})
	}

	// pg-pool call it when it drop a client. Fake only count the calls
	_pulseQueue(): void {
		this.world.pulses += 1
	}

	// what pool.connect() do with Client option: make client, connect it (promise form)
	async checkout(): Promise<unknown> {
		const Client = this.options['Client'] as TClientClass
		const client = new Client(this.options)
		await client.connect()
		return client
	}

	// same, callback form pg-pool use
	checkoutWithCallback(callback: TConnectCallback): void {
		const Client = this.options['Client'] as TClientClass
		new Client(this.options).connect(callback)
	}
}

// driver whose clients follow world.script
export function fakeDriver(world: IFakeWorld): IDbDriver<FakePool> {
	class Pool extends FakePool {
		constructor(options: Record<string, unknown>) {
			super(options, world)
			world.poolOptions.push(options)
		}
	}
	// EventEmitter like real pg Client: 'error' event w/o listener throw
	class Client extends EventEmitter {
		readonly record: IFakeClientRecord
		readonly connection?: { readonly stream?: { destroy(): unknown } }
		constructor(options: Record<string, unknown>) {
			super()
			// throw before the client is recorded: a client that cannot be built never exists
			if (world.script.construct !== 'ok') throw world.script.construct.error
			this.record = { ended: 0, destroyed: 0, emitter: this, options }
			world.clients.push(this.record)
			const stream = {
				destroy: (): void => {
					this.record.destroyed += 1
				}
			}
			if (world.script.connection === 'stream') this.connection = { stream }
			if (world.script.connection === 'no stream') this.connection = {}
		}

		connect(callback?: TConnectCallback): Promise<unknown> | undefined {
			const how = world.script.connect
			// reject with raw script value on purpose, may be non-Error
			// eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
			const settle = (): Promise<unknown> => (how === 'ok' ? Promise.resolve(this) : how === HANG ? new Promise(() => undefined) : Promise.reject(how.error))
			if (callback === undefined) return settle()
			settle().then(
				() => {
					callback(null)
				},
				(error: unknown) => {
					callback(error as Error)
				}
			)
			return undefined
		}

		query(text: string): Promise<{ rows: Record<string, unknown>[] }> {
			world.statements.push(text)
			const zone = world.script.timeZone
			if (zone === HANG) return new Promise(() => undefined)
			// eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
			if (typeof zone === 'object') return Promise.reject(zone.error)
			return Promise.resolve({ rows: zone === NO_ROW ? [] : [{ TimeZone: zone }] })
		}

		end(): Promise<void> {
			this.record.ended += 1
			const how = world.script.end
			if (how === HANG) return new Promise(() => undefined)
			return how === 'reject' ? Promise.reject(new Error('end failed')) : Promise.resolve()
		}
	}
	return { Pool, Client, types: { getTypeParser: () => (value: string) => value } }
}
