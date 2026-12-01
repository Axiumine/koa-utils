/**
 * Stateful fake of `redisClient`: hashes + strings in maps, TTL on a fake clock, atomic MULTI/EXEC.
 *
 * Why: `fakeRedisMulti` record calls, keep no state → cannot show what a revoke leave behind. Interleaving spec
 * need real state: login write hash, revoke SETEX the mark, guard read both back.
 * Commands stubbed on `redisClient`: hGetAll, hGet, hSet, get, setEx, setNX, expire, del, multi (hSet expire hGet del setNX get).
 * Atomic: one command, or one exec, run with no await inside → nothing runs between its ops (same as Redis).
 * Gate: every command (or exec) `await` a gate BEFORE it take effect. `hold(match)` park the first matching command there →
 * spec run other actor meanwhile, then `release()`. `failNext(match, err)` make it reject. Never-released hold = Redis hang.
 * Command label: plain → its name (`get`, `setEx`, `hGetAll`, `del`...). Exec → `multi:` + op names joined by `,`
 * (`multi:setNX,expire,get` = stamp ensure, `multi:hSet,expire` = session write, `multi:hGet,del` = logout read + delete).
 * TTL: `advance(ms)` move clock, expired key vanish on next touch. Only keys with `expire` / `setEx` / seed ttl expire.
 */
import { redisClient } from '@dataSources/Redis.mjs'
import sinon from 'sinon'

interface ICmd {
	// label, see header
	name: string
	// key of the command, or routing arg of an exec
	key: string
}

type TMatch = string | ((cmd: ICmd) => boolean)

interface IGate {
	// resolve when a command is parked at the gate
	reached: Promise<void>
	release(): void
}

interface IHold {
	match: (cmd: ICmd) => boolean
	skip: number
	fired: boolean
	reached: () => void
	released: Promise<void>
}

interface IFailure {
	match: (cmd: ICmd) => boolean
	skip: number
	error: Error
	fired: boolean
}

interface IOp {
	command: 'hSet' | 'expire' | 'hGet' | 'del' | 'setNX' | 'get'
	args: unknown[]
}

export interface IFakeRedisStore {
	hashes: Map<string, Record<string, string>>
	strings: Map<string, string>
	// every command that took effect, in order (parked and failed ones appear only when they finally run)
	log: ICmd[]
	// seed state without a command, `ttlSeconds` optional
	seedHash(key: string, data: Record<string, string>, ttlSeconds?: number): void
	seedString(key: string, value: string, ttlSeconds?: number): void
	// move the fake clock
	advance(ms: number): void
	// park the (skip+1)-th command that match, before it take effect
	hold(match: TMatch, skip?: number): IGate
	// make the (skip+1)-th command that match reject with `error`, nothing written
	failNext(match: TMatch, error: Error, skip?: number): void
}

const matcher = (match: TMatch): ((cmd: ICmd) => boolean) => (typeof match === 'string' ? (cmd) => cmd.name === match : match)

// same rule as the real encoder (and fakeRedisMulti): only string | Buffer | number values, else TypeError at exec
function findEncodeError(data: unknown): TypeError | undefined {
	for (const [field, value] of Object.entries(data as Record<string, unknown>)) {
		if (typeof value !== 'string' && typeof value !== 'number' && !Buffer.isBuffer(value)) {
			return new TypeError(`"${field}" must be of type "string | Buffer", got ${typeof value} instead`)
		}
	}
	return undefined
}

export function fakeRedisStore(): IFakeRedisStore {
	const hashes = new Map<string, Record<string, string>>()
	const strings = new Map<string, string>()
	const deadlines = new Map<string, number>()
	const log: ICmd[] = []
	const holds: IHold[] = []
	const failures: IFailure[] = []
	let clock = 0

	const exists = (key: string) => hashes.has(key) || strings.has(key)
	// lazy expiry: a key past its deadline is gone when next touched
	const touch = (key: string) => {
		const deadline = deadlines.get(key)
		if (deadline !== undefined && deadline <= clock) {
			hashes.delete(key)
			strings.delete(key)
			deadlines.delete(key)
		}
	}
	const setDeadline = (key: string, seconds: number) => deadlines.set(key, clock + seconds * 1000)

	// first unfired entry whose match hit and whose skip count is spent; others on the path count one command down
	const take = <T extends { match: (cmd: ICmd) => boolean; skip: number; fired: boolean }>(list: T[], cmd: ICmd): T | undefined => {
		for (const entry of list) {
			if (!entry.fired && entry.match(cmd)) {
				if (entry.skip > 0) {
					entry.skip--
					continue
				}
				entry.fired = true
				return entry
			}
		}
		return undefined
	}

	async function pass(cmd: ICmd): Promise<void> {
		const failure = take(failures, cmd)
		if (failure !== undefined) {
			throw failure.error
		}
		const hold = take(holds, cmd)
		if (hold !== undefined) {
			hold.reached()
			await hold.released
		}
		log.push(cmd)
	}

	// effect of one op, sync, as a table: reply as node-redis give it
	const effects: Record<IOp['command'], (key: string, args: unknown[]) => unknown> = {
		hSet: (key, [data]) => {
			const hash = hashes.get(key) ?? {}
			const fields = Object.entries(data as object).map(([field, value]) => [field, String(value)] as const)
			hashes.set(key, { ...hash, ...Object.fromEntries(fields) })
			return fields.filter(([field]) => !(field in hash)).length
		},
		expire: (key, [seconds]) => {
			if (!exists(key)) {
				return 0
			}
			setDeadline(key, seconds as number)
			return 1
		},
		hGet: (key, [field]) => hashes.get(key)?.[field as string] ?? null,
		del: (key) => {
			const had = exists(key)
			hashes.delete(key)
			strings.delete(key)
			deadlines.delete(key)
			return had ? 1 : 0
		},
		setNX: (key, [value]) => {
			if (exists(key)) {
				return 0
			}
			strings.set(key, value as string)
			return 1
		},
		get: (key) => strings.get(key) ?? null
	}

	function apply(op: IOp): unknown {
		const key = op.args[0] as string
		touch(key)
		return effects[op.command](key, op.args.slice(1))
	}

	// one plain command: gate, then effect
	async function run(name: string, op: IOp): Promise<unknown> {
		await pass({ name, key: op.args[0] as string })
		return apply(op)
	}

	sinon.stub(redisClient, 'hGetAll').callsFake((async (key: string) => {
		await pass({ name: 'hGetAll', key })
		touch(key)
		return { ...hashes.get(key) }
	}) as never)
	sinon.stub(redisClient, 'hGet').callsFake(((key: string, field: string) => run('hGet', { command: 'hGet', args: [key, field] })) as never)
	sinon.stub(redisClient, 'hSet').callsFake(((key: string, data: object) => run('hSet', { command: 'hSet', args: [key, data] })) as never)
	sinon.stub(redisClient, 'get').callsFake(((key: string) => run('get', { command: 'get', args: [key] })) as never)
	sinon.stub(redisClient, 'setNX').callsFake(((key: string, value: string) => run('setNX', { command: 'setNX', args: [key, value] })) as never)
	sinon.stub(redisClient, 'expire').callsFake(((key: string, seconds: number) => run('expire', { command: 'expire', args: [key, seconds] })) as never)
	sinon.stub(redisClient, 'del').callsFake(((key: string) => run('del', { command: 'del', args: [key] })) as never)
	sinon.stub(redisClient, 'setEx').callsFake((async (key: string, seconds: number, value: string) => {
		await pass({ name: 'setEx', key })
		touch(key)
		hashes.delete(key)
		strings.set(key, value)
		setDeadline(key, seconds)
		return 'OK'
	}) as never)

	sinon.stub(redisClient, 'multi').callsFake(((routing?: unknown) => {
		const ops: IOp[] = []
		const queue =
			(command: IOp['command']) =>
			(...args: unknown[]) => {
				ops.push({ command, args })
				return chain
			}
		const chain = {
			hSet: queue('hSet'),
			expire: queue('expire'),
			hGet: queue('hGet'),
			del: queue('del'),
			setNX: queue('setNX'),
			get: queue('get'),
			exec: async () => {
				await pass({ name: `multi:${ops.map((op) => op.command).join(',')}`, key: String(routing ?? ops[0]?.args[0]) })
				const encodeError = ops.map((op) => (op.command === 'hSet' ? findEncodeError(op.args[1]) : undefined)).find((e) => e !== undefined)
				if (encodeError !== undefined) {
					throw encodeError
				}
				return ops.map(apply)
			}
		}
		return chain
	}) as never)

	return {
		hashes,
		strings,
		log,
		seedHash(key, data, ttlSeconds) {
			hashes.set(key, { ...data })
			if (ttlSeconds !== undefined) {
				setDeadline(key, ttlSeconds)
			}
		},
		seedString(key, value, ttlSeconds) {
			strings.set(key, value)
			if (ttlSeconds !== undefined) {
				setDeadline(key, ttlSeconds)
			}
		},
		advance(ms) {
			clock += ms
		},
		hold(match, skip = 0) {
			let release!: () => void
			let reached!: () => void
			const reachedPromise = new Promise<void>((resolve) => (reached = resolve))
			const released = new Promise<void>((resolve) => (release = resolve))
			holds.push({ match: matcher(match), skip, fired: false, reached, released })
			return { reached: reachedPromise, release }
		},
		failNext(match, error, skip = 0) {
			failures.push({ match: matcher(match), skip, error, fired: false })
		}
	}
}
