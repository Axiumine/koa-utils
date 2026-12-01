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

/**
 * Connects `pgClient`. Call it once: a second call, after a failed connect or on a connected client, makes `pg` throw
 * `Client has already been connected. You cannot reuse a client.`, which this function reports as `{ shutdown: true }`.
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
				console.info('[PostgreSQL Client]', msg.channel)
				console.info('[PostgreSQL Client]', msg.payload)
				Sentry.captureMessage(`[PostgreSQL Client] notification: ${msg.channel}`, {
					level: 'warning',
					extra: {
						channel: msg.channel,
						payload: msg.payload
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
