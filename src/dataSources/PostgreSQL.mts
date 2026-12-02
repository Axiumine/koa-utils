import { envInt } from '@private/dataSources/envInt.mjs'
import { envString } from '@private/dataSources/envString.mjs'
import { errorMessage } from '@private/dataSources/errorMessage.mjs'
import { loadEnv } from '@private/lib/loadEnv.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import pg from 'pg'

const { Client, Pool } = pg

loadEnv()

// An unset POSTGRESQL_* variable stays undefined, so pg falls back to its own defaults (PGUSER, PGHOST, ...).
const connection = {
	user: envString(process.env['POSTGRESQL_USER']),
	password: envString(process.env['POSTGRESQL_PWD']),
	host: envString(process.env['POSTGRESQL_HOST']),
	port: envInt(process.env['POSTGRESQL_PORT']),
	database: envString(process.env['POSTGRESQL_DBNAME'])
}

/**
 * A single `pg.Client`, for transactions and single-connection use. It cannot be reconnected: `pg` refuses a second
 * `connect()` on a client, and a client whose connection dropped (restart, failover, proxy reset) stays unqueryable
 * until the process restarts. `pgPool` is no way around that: when an idle pooled client fails, its error listener
 * below ends the process. Run the service under a process manager that restarts it.
 *
 * @deprecated Use `createPool` (`@axiumine/koa-utils/lib/PostgreSQL/pool/createPool`) and `withTx`
 * (`@axiumine/koa-utils/lib/PostgreSQL/tx/withTx`): a client of the pool is checked out for each transaction, so no
 * single connection has to last for the life of the process, and an idle client that fails is logged and counted, not
 * fatal to the process.
 */
export const pgClient = new Client(connection)

export const pgPool = new Pool({
	...connection,
	max: envInt(process.env['POSTGRESQL_POOL_MAX']),
	idleTimeoutMillis: envInt(process.env['POSTGRESQL_IDLE_TIMEOUT'])
})

// the pool will emit an error on behalf of any idle clients
// it contains if a backend error or network partition happens
/* c8 ignore start -- idle-client error path: requires live pg backend partition, not unit-testable */
pgPool.on('error', (err) => {
	console.error('Unexpected error on idle client', err)
	process.exit(-1)
})
/* c8 ignore stop */

/*************************
 * Client, for transaction and single connection
 */

/* eslint-disable @typescript-eslint/no-deprecated, sonarjs/deprecation -- the deprecated functions below use the deprecated `pgClient` of this module */

/**
 * Connects `pgClient`. Call it once: a second call, after a failed connect or on a connected client, makes `pg` throw
 * `Client has already been connected. You cannot reuse a client.`, which this function reports as `{ shutdown: true }`.
 *
 * The listener it adds for `'notification'` logs and reports the channel and the length of the payload, never the
 * payload. To handle notifications yourself, register your own `'notification'` listener on `pgClient` before you call
 * this function: it adds none when one exists.
 *
 * @deprecated Use `createPool` and `withTx`, see `pgClient`.
 */
export const PostgreSQLClientConnect = async () => {
	console.info('[PostgreSQL Client] Try connect to database... ')

	try {
		await pgClient.connect()

		// Attach an error listener only once
		if (!pgClient.listenerCount('error')) {
			pgClient.on('error', (e) => {
				const catchMex = '[PostgreSQL Client] something bad has happened!'
				Sentry.captureException(e, {
					extra: { detail: catchMex }
				})
				console.error(catchMex, errorMessage(e))
			})
		}
		if (!pgClient.listenerCount('notification')) {
			pgClient.on('notification', (msg) => {
				// The payload is not logged and not reported: a NOTIFY often carries a whole row, personal data included
				// (`row_to_json(NEW)::text`), and it would reach the log and a third party. Its length is enough to see it arrive.
				const payloadLength = msg.payload?.length ?? 0
				console.info('[PostgreSQL Client]', msg.channel)
				console.info('[PostgreSQL Client]', 'payload length', payloadLength)
				Sentry.captureMessage(`[PostgreSQL Client] notification: ${msg.channel}`, {
					level: 'warning',
					extra: {
						channel: msg.channel,
						payloadLength
					}
				})
			})
		}
		// https://www.postgresql.org/docs/9.6/static/plpgsql-errors-and-messages.html
		if (!pgClient.listenerCount('notice')) {
			pgClient.on('notice', (msg) => {
				Sentry.captureMessage(`[PostgreSQL Client] notice: ${msg.message}`, 'warning')
			})
		}
		console.info('[PostgreSQL Client] OK: PostgreSQL connection has been established successfully.')
	} catch (error) {
		throw {
			message: '[PostgreSQL Client] FAIL: Unable to connect to the database: ' + String(error),
			shutdown: true
		}
	}
}

/**
 * Ends `pgClient`.
 *
 * @deprecated Use `createPool` and `withTx`, see `pgClient`.
 */
export const PostgreSQLClientDisconnect = async () => {
	console.info('[PostgreSQL Client] Try close connection to database... ')
	try {
		await pgClient.end()
		console.info('[PostgreSQL Client] OK: PostgreSQL connection has been closed successfully.')
	} catch (error) {
		throw {
			message: '[PostgreSQL Client] FAIL: Unable to close the database connection: ' + String(error),
			shutdown: true
		}
	}
}

/* eslint-enable @typescript-eslint/no-deprecated, sonarjs/deprecation -- end of the deprecated client section */

/*************************
 * Pool
 *
 * -- USE WITH --
 *
 * const pgPoolClient = await pgPool.connect()
 * your queries.. await client.query('YOUR_QUERY')
 * pgPoolClient.release()
 */

export const PostgreSQLPoolDisconnect = async () => {
	console.log('[PostgreSQL Pool] Try close connection to database... ')
	try {
		await pgPool.end()
		console.info('[PostgreSQL Pool] OK: PostgreSQL connection has been closed successfully.')
	} catch (error) {
		throw {
			message: '[PostgreSQL Pool] FAIL: Unable to close the database connection: ' + String(error),
			shutdown: true
		}
	}
}
