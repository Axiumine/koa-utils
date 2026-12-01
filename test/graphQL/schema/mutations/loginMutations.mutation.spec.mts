/**
 * Mutation-testing guards for login4Ever / loginAdmin / loginRememberme.
 *
 * 3 resolvers share 1 shape → 1 table-driven spec. Each case pin 1 survivor of Stryker:
 * arg schema types, email normalisation, `checkPwdLen` call, `accessToken` initial value,
 * Sentry: expected GraphQLError never reported, unexpected Error reported once (via `tryCatchRethrow`),
 * session + cookie created once, after the commit.
 * Revoke: callback order = creds → ensureLoginStamp → stats write; session after commit with stamp of LAST run;
 * ensure fail / hang → 500, no stats write, no session, no cookie.
 */
import { login4Ever } from '../../../../dist/graphQL/schema/mutations/login4Ever.mjs'
import { loginAdmin } from '../../../../dist/graphQL/schema/mutations/loginAdmin.mjs'
import { loginRememberme } from '../../../../dist/graphQL/schema/mutations/loginRememberme.mjs'
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import UserAdminKoaUtils from '@private/graphQL/models/MongoDB/private/UserAdminKoaUtils.mjs'
import { expect } from 'chai'
import sinon from 'sinon'
import mongoose, { Types } from 'mongoose'

import { expectGraphQLErrorAsync } from '../../../helpers/assertGraphQLError.mjs'
import { fakeRedisMulti, type IFakeMulti, type TExecHandler } from '../../../helpers/fakeRedisMulti.mjs'
import { useRedisKey } from '../../../helpers/redisKeyEnv.mjs'
import '../../../helpers/refreshCookieEnv.mjs'
import { ISentryProbe, startSentryProbe } from '../../../helpers/sentryProbeS2.mjs'

interface ILoginCase {
	name: string
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	mutation: any
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	model: any
	extraArgs: Record<string, unknown>
	argNames: string[]
}

const cases: ILoginCase[] = [
	{ name: 'login4Ever', mutation: login4Ever, model: UserBase, extraArgs: {}, argNames: ['email', 'password'] },
	{
		name: 'loginAdmin',
		mutation: loginAdmin,
		model: UserAdminKoaUtils,
		extraArgs: { rememberMe: false },
		argNames: ['email', 'password', 'rememberMe']
	},
	{
		name: 'loginRememberme',
		mutation: loginRememberme,
		model: UserBase,
		extraArgs: { rememberMe: true },
		argNames: ['email', 'password', 'rememberMe']
	}
]

function makeSession() {
	return {
		withTransaction: async (fn: () => Promise<void>) => {
			await fn()
		},
		endSession: sinon.stub().resolves()
	}
}

function makeQuery(value: unknown) {
	const q = {
		select: () => q,
		session: () => q,
		lean: () => Promise.resolve(value),
		exec: () => Promise.resolve(value)
	}
	return q
}

function fakeUser() {
	return {
		_id: new Types.ObjectId(),
		login: { password: 'hashedpwd', lastLogin: null },
		account: { email: { valid: true }, deleted: false, disabled: false }
	}
}

function makeCtx() {
	return { cookies: { set: sinon.stub() } } as unknown as { cookies: { set: sinon.SinonStub } }
}

const MARK_A = `s${'a1'.repeat(16)}`
const MARK_B = `r${'b2'.repeat(16)}`

// exec handler: ensure exec (starts with setNX) answer next mark of the list, last one repeat; others answer 1 per op.
// `events` get 'ensure' / 'session' per exec → spec read order of Redis vs Mongo steps.
function marksHandler(marks: string[], events: string[] = []): TExecHandler {
	let next = 0
	return (ops) => {
		events.push(ops[0]?.command === 'setNX' ? 'ensure' : 'session')
		return ops.map((op) => (op.command === 'get' ? (marks[Math.min(next++, marks.length - 1)] as string) : 1))
	}
}

const stampsOf = (multi: IFakeMulti) => multi.sessionWrites().map((w) => (w.data as { stamp?: string }).stamp)

for (const c of cases) {
	describe(`${c.name} — mutation guards`, () => {
		useRedisKey()
		let startSessionStub: sinon.SinonStub
		let findOneStub: sinon.SinonStub
		let multi: IFakeMulti
		let probe: ISentryProbe

		beforeEach(async () => {
			startSessionStub = sinon.stub(mongoose, 'startSession').resolves(makeSession() as never)
			findOneStub = sinon.stub(c.model, 'findOne')
			sinon.stub(c.model, 'updateOne').resolves({ modifiedCount: 1 } as never)
			multi = fakeRedisMulti()
			sinon.stub(redisClient, 'del').resolves(0)
			sinon.stub(SocketLabsLib.prototype, 'accountDisabled').resolves()
			const bcryptMod = (await import('@node-rs/bcrypt')).default
			sinon.stub(bcryptMod, 'compare').resolves(true)
			sinon.stub(bcryptMod, 'hash').resolves('$hashed$')
			probe = await startSentryProbe()
		})

		afterEach(async () => {
			await probe.stop()
			sinon.restore()
		})

		it('declares every arg as a non-null scalar', () => {
			expect(Object.keys(c.mutation.args).sort()).to.deep.equal([...c.argNames].sort())
			expect(c.mutation.args.email.type.toString()).to.equal('String!')
			expect(c.mutation.args.password.type.toString()).to.equal('String!')
		})

		it('trims + lowercases the email before the lookup', async () => {
			findOneStub.returns(makeQuery(fakeUser()))

			await c.mutation.resolve(null, { email: '  USER@Test.COM \t', password: 'validpass12', ...c.extraArgs }, makeCtx())

			expect(findOneStub.calledOnce).to.equal(true)
			expect(Object.values(findOneStub.firstCall.args[0])).to.deep.equal(['user@test.com'])
		})

		it('rejects a too-short password with 400 before any session is opened', async () => {
			await expectGraphQLErrorAsync(
				() => c.mutation.resolve(null, { email: 'a@b.it', password: '1', ...c.extraArgs }, makeCtx()),
				400,
				'Bad Request',
				'Password is too short'
			)
			expect(startSessionStub.called).to.equal(false)
		})

		it('returns an empty accessToken when the transaction body never ran, and mints no session', async () => {
			startSessionStub.resolves({
				withTransaction: async () => undefined,
				endSession: sinon.stub().resolves()
			} as never)
			const ctx = makeCtx()

			const result = await c.mutation.resolve(null, { email: 'a@b.it', password: 'validpass12', ...c.extraArgs }, ctx)

			expect(result).to.deep.equal({ accessToken: '' })
			expect(multi.stub.called, 'no Redis session without an authenticated user').to.equal(false)
			expect(ctx.cookies.set.called, 'no cookie without an authenticated user').to.equal(false)
		})

		it('SECURITY: a transaction callback re-run by the driver still creates one session and one cookie', async () => {
			// Driver re-run the callback when commit fail with TransientTransactionError. Redis write + cookie
			// were inside it → each run minted a token pair, earlier keys stayed orphaned, response carried 2 cookies.
			findOneStub.returns(makeQuery(fakeUser()))
			startSessionStub.resolves({
				withTransaction: async (fn: () => Promise<void>) => {
					await fn()
					await fn()
				},
				endSession: sinon.stub().resolves()
			} as never)
			const ctx = makeCtx()

			const result = (await c.mutation.resolve(null, { email: 'a@b.it', password: 'validpass12', ...c.extraArgs }, ctx)) as {
				accessToken: string
			}

			expect(multi.sessionWrites(), 'one access + one refresh hash').to.have.lengthOf(2)
			expect(ctx.cookies.set.callCount, 'one refresh_token cookie').to.equal(1)
			expect(multi.sessionWrites()[0]?.key).to.equal(`${process.env['REDIS_KEY']}access:${result.accessToken}`)
		})

		it('SECURITY: a commit that fails after the callback leaves no Redis session and no cookie', async () => {
			// Callback ran, then commit threw → catch only reset a local variable: live refresh key + signed
			// cookie remained while the caller got 500. hSet + expire stubbed to resolve: the old in-callback write
			// would reach them (unstubbed → ClientClosedError → 500 anyway → spec green on old code).
			const hSetStub = sinon.stub(redisClient, 'hSet').resolves(0)
			const expireStub = sinon.stub(redisClient, 'expire').resolves(1)
			findOneStub.returns(makeQuery(fakeUser()))
			startSessionStub.resolves({
				withTransaction: async (fn: () => Promise<void>) => {
					await fn()
					throw new Error('commit failed')
				},
				endSession: sinon.stub().resolves()
			} as never)
			const ctx = makeCtx()

			await expectGraphQLErrorAsync(
				() => c.mutation.resolve(null, { email: 'a@b.it', password: 'validpass12', ...c.extraArgs }, ctx),
				500,
				'Internal Server Error'
			)

			expect(multi.sessionWrites(), 'no Redis session hash (the stamp ensure ran inside the callback)').to.have.lengthOf(0)
			expect(hSetStub.called, 'no hash written outside MULTI').to.equal(false)
			expect(expireStub.called, 'no TTL set outside MULTI').to.equal(false)
			expect(ctx.cookies.set.called, 'no cookie').to.equal(false)
		})

		it('creates the session only after the transaction has committed', async () => {
			findOneStub.returns(makeQuery(fakeUser()))
			let writtenBeforeCommit = -1
			startSessionStub.resolves({
				withTransaction: async (fn: () => Promise<void>) => {
					await fn()
					// callback done, commit not yet reported: no session hash may be in Redis (the stamp ensure is allowed)
					writtenBeforeCommit = multi.sessionWrites().length
				},
				endSession: sinon.stub().resolves()
			} as never)

			await c.mutation.resolve(null, { email: 'a@b.it', password: 'validpass12', ...c.extraArgs }, makeCtx())

			expect(writtenBeforeCommit).to.equal(0)
			expect(multi.sessionWrites()).to.have.lengthOf(2)
		})

		it('a Redis failure after the commit is reported once by setRedisLoginSession and answered 500: no cookie, nothing returned', async () => {
			findOneStub.returns(makeQuery(fakeUser()))
			multi.stub.restore()
			// ensure (starts w/ setNX) answer, session hashes (start w/ hSet) reject → failure sit in session write, after commit
			const ensureOk = marksHandler([MARK_A])
			const failing = fakeRedisMulti((ops) =>
				ops[0]?.command === 'setNX' ? ensureOk(ops) : Promise.reject(new Error('redis down'))
			)
			const ctx = makeCtx()

			await expectGraphQLErrorAsync(
				() => c.mutation.resolve(null, { email: 'a@b.it', password: 'validpass12', ...c.extraArgs }, ctx),
				500,
				'Internal Server Error'
			)
			await probe.flush()

			expect(ctx.cookies.set.called).to.equal(false)
			// both session hashes tried: failure was in session write, not in mark read before commit
			expect(failing.sessionWrites(), 'the session write was reached').to.have.lengthOf(2)
			// 1 report in total: setRedisLoginSession capture it, then tryCatchRethrow rethrow its GraphQLError w/o capture. 2 = double report
			expect(probe.texts()).to.deep.equal(['redis down'])
		})

		it('SECURITY: a plain Error from the post-commit session step is answered as the fixed 500 and reported to Sentry', async () => {
			// Redis failure already come out of setRedisLoginSession as GraphQLError 500 → same answer if the
			// step sat outside the try. Plain Error from cookie write reach client raw ('cookie boom') unless
			// the step stay inside the try, where catch report it + tryCatchRethrow map it.
			findOneStub.returns(makeQuery(fakeUser()))
			const ctx = makeCtx()
			ctx.cookies.set.throws(new Error('cookie boom'))

			await expectGraphQLErrorAsync(
				() => c.mutation.resolve(null, { email: 'a@b.it', password: 'validpass12', ...c.extraArgs }, ctx),
				500,
				'Internal Server Error'
			)
			await probe.flush()

			expect(ctx.cookies.set.calledOnce, 'the throwing cookie write was reached').to.equal(true)
			// exactly 1 event: login catch no longer capture, only tryCatchRethrow do. 2 = direct capture came back
			expect(probe.texts()).to.deep.equal(['cookie boom'])
		})

		it('SECURITY: an unknown address (401) is answered and not reported to Sentry', async () => {
			// 1 event per wrong login = anyone burn consumer Sentry quota, no limiter on this route
			findOneStub.returns(makeQuery(null))

			await expectGraphQLErrorAsync(
				() => c.mutation.resolve(null, { email: 'no@test.com', password: 'validpass12', ...c.extraArgs }, makeCtx()),
				401,
				'Unauthorized'
			)
			await probe.flush()

			expect(probe.events).to.have.lengthOf(0)
		})

		it('SECURITY: a wrong password (403) is answered and not reported to Sentry', async () => {
			findOneStub.returns(makeQuery(fakeUser()))
			const bcryptMod = (await import('@node-rs/bcrypt')).default
			;(bcryptMod.compare as unknown as sinon.SinonStub).resolves(false)
			const ctx = makeCtx()

			await expectGraphQLErrorAsync(
				() => c.mutation.resolve(null, { email: 'a@b.it', password: 'validpass12', ...c.extraArgs }, ctx),
				403,
				'Forbidden'
			)
			await probe.flush()

			expect(probe.events).to.have.lengthOf(0)
			expect(ctx.cookies.set.called, 'no cookie').to.equal(false)
		})

		it('SECURITY: a disabled account (403) is answered and not reported to Sentry', async () => {
			const user = fakeUser()
			user.account.disabled = true
			findOneStub.returns(makeQuery(user))

			await expectGraphQLErrorAsync(
				() => c.mutation.resolve(null, { email: 'a@b.it', password: 'validpass12', ...c.extraArgs }, makeCtx()),
				403,
				'Forbidden'
			)
			await probe.flush()

			expect(probe.events).to.have.lengthOf(0)
		})

		it('SECURITY: inside the callback the order is credential read, stamp ensure, stats write; the session comes after the commit', async () => {
			// ensure before cred read → stamp for unauthenticated user + Redis write per any email.
			// ensure after stats write → lock held during Redis wait, stamp maybe older than write.
			// ensure gone → session without stamp. Each reorder break exact list below. Parallel ensure + stats: revokeInterleavings.
			const events: string[] = []
			const user = fakeUser()
			findOneStub.callsFake(() => {
				events.push('read')
				return makeQuery(user)
			})
			;(c.model.updateOne as sinon.SinonStub).callsFake(async () => {
				events.push('stats')
				return { modifiedCount: 1 }
			})
			multi.stub.restore()
			multi = fakeRedisMulti(marksHandler([MARK_A], events))
			startSessionStub.resolves({
				withTransaction: async (fn: () => Promise<void>) => {
					await fn()
					events.push('commit')
				},
				endSession: sinon.stub().resolves()
			} as never)

			await c.mutation.resolve(null, { email: 'a@b.it', password: 'validpass12', ...c.extraArgs }, makeCtx())

			expect(events).to.deep.equal(['read', 'ensure', 'stats', 'commit', 'session', 'session'])
			const ensureKey = `${process.env['REDIS_KEY']}stamp:${user._id.toHexString()}`
			expect(multi.routings[0], 'ensure routed by the mark key of the authenticated user').to.equal(ensureKey)
			expect(multi.execs[0]?.map((op) => op.command)).to.deep.equal(['setNX', 'expire', 'get'])
			expect(multi.execs[0]?.every((op) => op.args[0] === ensureKey)).to.equal(true)
		})

		it('SECURITY: both session hashes carry the stamp the ensure answered', async () => {
			findOneStub.returns(makeQuery(fakeUser()))
			multi.stub.restore()
			multi = fakeRedisMulti(marksHandler([MARK_A]))

			await c.mutation.resolve(null, { email: 'a@b.it', password: 'validpass12', ...c.extraArgs }, makeCtx())

			expect(stampsOf(multi)).to.deep.equal([MARK_A, MARK_A])
		})

		it('SECURITY: a re-run of the callback ensures again and the session carries the stamp of the LAST run', async () => {
			// run 1 read mark A, revoke land, run 2 read mark B. Stamp A kept by mistake → session dead at once (reset
			// already replaced A).
			findOneStub.returns(makeQuery(fakeUser()))
			multi.stub.restore()
			multi = fakeRedisMulti(marksHandler([MARK_A, MARK_B]))
			startSessionStub.resolves({
				withTransaction: async (fn: () => Promise<void>) => {
					await fn()
					await fn()
				},
				endSession: sinon.stub().resolves()
			} as never)

			await c.mutation.resolve(null, { email: 'a@b.it', password: 'validpass12', ...c.extraArgs }, makeCtx())

			expect(multi.execs.filter((ops) => ops[0]?.command === 'setNX'), 'one ensure per run').to.have.lengthOf(2)
			expect(stampsOf(multi)).to.deep.equal([MARK_B, MARK_B])
		})

		it('SECURITY: an ensure that fails gives 500 and writes nothing: no stats write, no session, no cookie', async () => {
			// ensure first → Redis down = login fail BEFORE lastLogin write (intended behaviour change, see CHANGELOG)
			findOneStub.returns(makeQuery(fakeUser()))
			multi.stub.restore()
			multi = fakeRedisMulti(() => Promise.reject(new Error('redis down')))
			const ctx = makeCtx()

			await expectGraphQLErrorAsync(
				() => c.mutation.resolve(null, { email: 'a@b.it', password: 'validpass12', ...c.extraArgs }, ctx),
				500,
				'Internal Server Error'
			)

			expect((c.model.updateOne as sinon.SinonStub).called, 'lastLogin must not be written').to.equal(false)
			expect(multi.sessionWrites()).to.have.lengthOf(0)
			expect(ctx.cookies.set.called).to.equal(false)
			// mark read fail inside the try: plain Error → tryCatchRethrow capture it once
			await probe.flush()
			expect(probe.texts()).to.deep.equal(['redis down'])
		})

		it('SECURITY: an ensure that never answers is cut at 3000 ms: 500, no stats write, no session, no cookie', async () => {
			// Redis hang inside Mongo transaction = open transaction + held snapshot for ever without the deadline
			findOneStub.returns(makeQuery(fakeUser()))
			multi.stub.restore()
			multi = fakeRedisMulti(() => new Promise<unknown[]>(() => undefined))
			const ctx = makeCtx()
			const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			let outcome: Promise<unknown>
			try {
				outcome = c.mutation
					.resolve(null, { email: 'a@b.it', password: 'validpass12', ...c.extraArgs }, ctx)
					.then(
						() => 'resolved',
						(e: { message: string }) => e.message
					)
				await clock.tickAsync(2999)
				expect((c.model.updateOne as sinon.SinonStub).called, 'still waiting at 2999 ms').to.equal(false)
				await clock.tickAsync(1)
			} finally {
				clock.restore()
			}

			expect(await outcome).to.equal('Internal Server Error')
			expect((c.model.updateOne as sinon.SinonStub).called).to.equal(false)
			expect(multi.sessionWrites()).to.have.lengthOf(0)
			expect(ctx.cookies.set.called).to.equal(false)
		})
	})
}
