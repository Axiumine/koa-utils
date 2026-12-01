/**
 * Fake MULTI chain for `redisClient.multi`.
 *
 * Session code write hash + TTL (and logout read + del, and the stamp ensure: setNX + expire + get) through
 * `redisClient.multi(key)...exec()`.
 * Stub `multi` → record routing arg + queued commands per exec → spec read them back.
 * `hSet` check values like real node-redis encoder: string | Buffer | number only, else TypeError.
 * Stub of `hSet` alone never see ObjectId value → refresh 500 hid behind green suite.
 */
import { redisClient } from '@dataSources/Redis.mjs'
import sinon from 'sinon'

interface IMultiOp {
	command: 'hSet' | 'expire' | 'hGet' | 'del' | 'setNX' | 'get'
	args: unknown[]
}

// default reply of queued `get`: a seed mark ('s' + 32 hex), what `ensureUserStamp` reads back on a fresh user
export const FAKE_SEED_STAMP = `s${'0123456789abcdef'.repeat(2)}`

export type TExecHandler = (ops: IMultiOp[]) => unknown[] | Promise<unknown[]>

// one hash + TTL write: hSet then expire, as storeRedisSessionKey queue them
export interface ISessionWrite {
	key: string
	data: Record<string, unknown>
	expireKey: unknown
	ttl: unknown
}

export interface IFakeMulti {
	stub: sinon.SinonStub
	// arg of each multi() call, in order
	routings: unknown[]
	// commands queued in each exec(), in order
	execs: IMultiOp[][]
	// each exec read as a hSet + expire pair, in order
	sessionWrites(): ISessionWrite[]
}

// reply per queued command: hGet → null (field absent), get → seed mark, setNX → 1 (key was absent), rest → 1
const defaultReplies: Record<IMultiOp['command'], unknown> = {
	hSet: 1,
	expire: 1,
	hGet: null,
	del: 1,
	setNX: 1,
	get: FAKE_SEED_STAMP
}
const defaultHandler: TExecHandler = (ops) => ops.map((op) => defaultReplies[op.command])

// real encoder rule: node-redis stringify numbers only, any other non string / Buffer value throw
function findEncodeError(data: unknown): TypeError | undefined {
	for (const [field, value] of Object.entries(data as Record<string, unknown>)) {
		if (typeof value !== 'string' && typeof value !== 'number' && !Buffer.isBuffer(value)) {
			return new TypeError(`"${field}" must be of type "string | Buffer", got ${typeof value} instead`)
		}
	}
	return undefined
}

export function fakeRedisMulti(onExec: TExecHandler = defaultHandler): IFakeMulti {
	const routings: unknown[] = []
	const execs: IMultiOp[][] = []

	const stub = sinon.stub(redisClient, 'multi').callsFake(((routing?: unknown) => {
		routings.push(routing)
		const ops: IMultiOp[] = []
		// real client throw at exec (encode time), not at queue time → same here
		let encodeError: TypeError | undefined
		const queue = (command: IMultiOp['command']) => (...args: unknown[]) => {
			if (command === 'hSet') {
				encodeError ??= findEncodeError(args[1])
			}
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
				if (encodeError !== undefined) {
					throw encodeError
				}
				execs.push(ops)
				return onExec(ops)
			}
		}
		return chain
	}) as never)

	// only the execs that start with hSet: ensure (setNX, expire, get) and logout (hGet, del) execs are no session write
	const sessionWrites = () =>
		execs
			.filter((ops) => ops[0]?.command === 'hSet')
			.map((ops) => {
				const [hSet, expire] = ops as [IMultiOp, IMultiOp]
				return { key: hSet.args[0] as string, data: hSet.args[1] as Record<string, unknown>, expireKey: expire.args[0], ttl: expire.args[1] }
			})

	return { stub, routings, execs, sessionWrites }
}
