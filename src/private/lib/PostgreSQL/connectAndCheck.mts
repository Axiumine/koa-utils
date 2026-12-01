import { DbConnectError } from '@lib/PostgreSQL/error/DbConnectError.mjs'
import { REQUIRED_SESSION_TIME_ZONE } from '@lib/PostgreSQL/pool/REQUIRED_SESSION_TIME_ZONE.mjs'

import { errorCodeOf } from './errorCodeOf.mjs'
import type { IClientShape } from './IClientShape.mjs'
import type { IConnectSettings } from './IConnectSettings.mjs'
import { watchClientErrors } from './watchClientErrors.mjs'

/** The error a failure of the connect, the login or the check is reported as. */
const connectErrorOf = (error: unknown): DbConnectError =>
	error instanceof DbConnectError ? error : new DbConnectError('CONNECT_FAILED', errorCodeOf(error))

async function checkSessionZone(client: IClientShape): Promise<void> {
	const answer = await client.query('SHOW timezone')
	if (answer.rows[0]?.['TimeZone'] !== REQUIRED_SESSION_TIME_ZONE) throw new DbConnectError('TIMEZONE_NOT_UTC')
}

/**
 * The connect of one client: the driver's connect, then `SHOW timezone`, all inside one deadline of
 * `connectTimeoutMs`. Resolves when the session is ready for the caller. On any failure it counts, logs the closed
 * reason (never the text of the driver), ends the client, destroys its socket and rejects with a `DbConnectError`.
 *
 * While it runs it listens to the `error` event of the client: pg-pool attaches its own listener only after this
 * function resolves, and an `error` event with no listener ends the process. An event during the window is a failure
 * of the connect (`CONNECT_FAILED`, with the code of the error). The listener is off again when this function settles.
 * The client must therefore be an `EventEmitter`, as the driver's own `Client` is: one with no `on` or no
 * `removeListener` makes this function reject with a `TypeError` before a timer or the connect is started.
 */
export async function connectAndCheck(
	client: IClientShape,
	connect: () => Promise<unknown>,
	settings: IConnectSettings
): Promise<void> {
	// The watch comes first: a client with no `on` or no `removeListener` (not an EventEmitter) fails here, before a timer is
	// armed and before the connect starts, so no timer is left to reject an unobserved promise later and no connection is
	// made that nothing would end.
	const watch = watchClientErrors(client)
	let timer: ReturnType<typeof setTimeout> | undefined
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			reject(new DbConnectError('CONNECT_TIMEOUT'))
		}, settings.connectTimeoutMs)
	})
	// An async wrapper, so a `connect` that throws before it returns a promise is a rejection too, handled below.
	const work = (async (): Promise<void> => {
		await connect()
		await checkSessionZone(client)
	})()
	try {
		await Promise.race([work, deadline, watch.dropped])
	} catch (error) {
		const failure = connectErrorOf(error)
		settings.count('db_pool_connect_failures_total')
		settings.logger.warn('database connection refused', {
			reason: failure.reason,
			...(failure.code === undefined ? {} : { errorCode: failure.code })
		})
		// The client is of no use: it is ended and its socket is destroyed. The end is not awaited: on a socket that never
		// answers it may not settle, and the caller is waiting for this rejection. The destroy is what the driver's own
		// connect timeout does: the end of a client that is still connecting only sends the FIN, and a peer that never
		// closes would hold the socket for ever.
		client.end().catch(() => undefined)
		client.connection?.stream?.destroy()
		throw failure
	} finally {
		clearTimeout(timer)
		watch.stop()
	}
}
