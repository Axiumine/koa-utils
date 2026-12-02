/**
 * Real Koa app for the refresh cookie specs: real Keygrip, real `tdwKoaErrorHandler`, real guards + resolvers.
 * Only Redis fake (`fakeRedisStore`, started by the spec) → `Set-Cookie` headers read on the wire.
 *
 * Routes: `/login` = `issueLoginSession` as the 3 login mutations call it after commit (mark from `ensureUserStamp`),
 * `/refresh` = `authenticatedAuthorizationHandler` then `refresh`, `/logout` = `authenticatedLogoutHandler` then `logout`.
 * Guards are built per request → `REFRESH_COOKIE_HOST_PREFIX` set between calls take effect, as a restart with another env.
 */
import { authenticatedAuthorizationHandler } from '../../dist/koa/middleware/authenticatedAuthorizationHandler/index.mjs'
import { authenticatedLogoutHandler } from '../../dist/koa/middleware/authenticatedLogoutHandler/index.mjs'
import { tdwKoaErrorHandler } from '../../dist/koa/tdwKoaErrorHandler.mjs'
import { logout } from '../../dist/graphQL/schema/mutations/logout.mjs'
import { refresh } from '../../dist/graphQL/schema/mutations/refresh.mjs'
import { ensureUserStamp } from '../../dist/lib/Redis/ensureUserStamp.mjs'
import { issueLoginSession } from '../../dist/private/graphQL/schema/mutations/issueLoginSession.mjs'
import Keygrip from 'keygrip'
import Koa from 'koa'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Types } from 'mongoose'

import type { ICookieJar } from './cookieJar.mjs'

export interface IReply {
	status: number
	setCookie: string[]
	text: string
}

export interface ICookieApp {
	/** One request, `cookie` = the `Cookie` header (none when `undefined`). */
	call(path: '/login' | '/refresh' | '/logout', cookie?: string): Promise<IReply>
	/** One request with the cookies of `jar`; the `Set-Cookie` of the reply go back into the jar. */
	callWith(jar: ICookieJar, path: '/login' | '/refresh' | '/logout'): Promise<IReply>
	close(): Promise<void>
}

const COOKIE_APP_USER = new Types.ObjectId()

export const cookieAppKeys = new Keygrip(['k1'])

export async function startCookieApp(): Promise<ICookieApp> {
	const app = new Koa()
	app.keys = ['k1']
	// silent → ctx.app.emit('error') from error handler not printed
	app.silent = true
	app.use(tdwKoaErrorHandler as never)
	app.use(async (ctx) => {
		if (ctx.path === '/login') {
			ctx.body = await issueLoginSession(ctx as never, COOKIE_APP_USER, await ensureUserStamp(COOKIE_APP_USER))
		} else if (ctx.path === '/refresh') {
			await authenticatedAuthorizationHandler(cookieAppKeys)(ctx as never, () => refresh.resolve(null, {}, ctx as never) as Promise<unknown>)
			ctx.body = 'refreshed'
		} else {
			await authenticatedLogoutHandler(cookieAppKeys)(ctx as never, () => logout.resolve(null, {}, ctx as never) as Promise<unknown>)
			ctx.body = 'logged out'
		}
	})
	const server = createServer(app.callback())
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const { port } = server.address() as AddressInfo

	const call: ICookieApp['call'] = async (path, cookie) => {
		const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: cookie === undefined ? {} : { cookie } })
		return { status: res.status, setCookie: res.headers.getSetCookie(), text: await res.text() }
	}

	return {
		call,
		async callWith(jar, path) {
			const reply = await call(path, jar.header())
			jar.absorb(reply.setCookie)
			return reply
		},
		async close() {
			server.closeAllConnections()
			await new Promise<void>((resolve) => server.close(() => resolve()))
		}
	}
}
