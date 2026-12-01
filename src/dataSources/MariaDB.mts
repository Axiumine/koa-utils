import { envDigits } from '@private/dataSources/envDigits.mjs'
import { envString } from '@private/dataSources/envString.mjs'
import { isRefusedStatementTimeout } from '@private/dataSources/isRefusedStatementTimeout.mjs'
import { isRetryableConnectionError } from '@private/dataSources/isRetryableConnectionError.mjs'
import { statementTimeSql } from '@private/dataSources/statementTimeSql.mjs'
import { loadEnv } from '@private/lib/loadEnv.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { Sequelize } from 'sequelize-typescript'

loadEnv()

// An unset MARIADB_IP leaves Sequelize's own default host ('localhost'). MARIADB_TIMEOUT and MARIADB_RETRY are read only when
// made of digits alone (a prefix read, '30s' as 30, would turn a malformed value into a real 30 ms limit). 0 is no limit for
// MARIADB_TIMEOUT.
const host = envString(process.env['MARIADB_IP'])
const statementTimeoutMs = envDigits(process.env['MARIADB_TIMEOUT'])

// Most attempts MARIADB_RETRY can ask for. The back-off has no ceiling (100 ms x 1.1^(attempt - 1) between attempts), so 30
// attempts wait about 15 s, and every attempt more makes the next wait longer: 100 attempts would wait 3.5 hours.
const MAX_ATTEMPTS = 30
const DEFAULT_ATTEMPTS = 5

export const sequelize = new Sequelize(
	// casts only satisfy the string-only signature; an unset var still reaches Sequelize as undefined, not as 'undefined'
	envString(process.env['MARIADB_DBNAME']) as string,
	envString(process.env['MARIADB_USER']) as string,
	envString(process.env['MARIADB_PWD']),
	{
		...(host === undefined ? {} : { host }),
		dialect: 'mariadb',
		query: { raw: true },
		pool: {
			// handleDisconnects: true,
			max: 13,
			min: 1,
			idle: 10000,
			acquire: 20000
		},
		retry: {
			// only an error raised while opening a connection is retried: see isRetryableConnectionError
			match: [isRetryableConnectionError],
			backoffBase: 100,
			backoffExponent: 1.1,
			backoffJitter: 0.1, // Add this required property
			// total attempts, not retries: 1 (or 0) switches the retry off, unset or not made of digits gives 5, above 30 gives 30
			max: Math.min(MAX_ATTEMPTS, Math.max(1, envDigits(process.env['MARIADB_RETRY']) ?? DEFAULT_ATTEMPTS))
		},
		dialectOptions: {
			useUTC: true,
			skipSetTimezone: true,
			compress: true,
			// The limit goes in as an init statement, not as the driver's queryTimeout option: the driver sends the same SET for
			// queryTimeout but neither awaits nor handles it, so a failing SET is an unhandled rejection (the process ends).
			// initSql is awaited: a failing SET is a failed connect, which the retry and MariaDBConnect rules already handle.
			// It must stay a string: Sequelize pushes its own SET time_zone onto an initSql array, which would grow the array
			// shared by every connection. No MARIADB_TIMEOUT (or 0) means no statement and no limit. A value above the maximum of
			// the server is sent as the maximum: see statementTimeSql.
			...(statementTimeoutMs ? { initSql: statementTimeSql(statementTimeoutMs) } : {})
		},
		port: parseInt(`${process.env['MARIADB_PORT']}`, 10),
		// Explicit `undefined` is load-bearing: Sequelize reads the key with hasOwnProperty, so omitting it would switch
		// query logging on. The cast only satisfies exactOptionalPropertyTypes (tsconfig.check.json); runtime is unchanged.
		/* c8 ignore next -- env-dependent boot config; covered only when MARIADB_LOGGING='false' */
		logging: (process.env['MARIADB_LOGGING'] === 'false' ? false : undefined) as false // disable print queries in console
	}
)

// One constant line, no driver text: the driver message can carry the host and the user name
const STATEMENT_TIMEOUT_HINT =
	'[MariaDB] MARIADB_TIMEOUT is set and the server refused SET max_statement_time. The server may not have this variable (MySQL 8.4 has none): unset MARIADB_TIMEOUT for this server.'

// The database name is checked when connecting and not at import, so a module that is only imported (for its types, or
// beside another database) still loads without MARIADB_DBNAME. The error goes through the catch of MariaDBConnect like a
// failed authenticate: reported to Sentry, then the same shutdown object.
const assertDatabaseName = () => {
	if (!sequelize.getDatabaseName()) {
		console.error('[MariaDB] MARIADB_DBNAME is not set')
		throw new Error('MARIADB_DBNAME is not set')
	}
}

// Setting up a connection.
export const MariaDBConnect = async () => {
	console.info('[MariaDB] Try connect to database... ')
	try {
		assertDatabaseName()
		await sequelize.authenticate()
		console.info('[MariaDB] OK: MariaDB connection has been established successfully.')
	} catch (e) {
		const catchMex = '[MariaDB] FAIL: Unable to connect to the database'
		Sentry.captureException(e, {
			extra: { detail: catchMex }
		})
		if (isRefusedStatementTimeout(e)) {
			console.error(STATEMENT_TIMEOUT_HINT)
		}
		throw {
			message: catchMex,
			shutdown: true
		}
	}
	return sequelize
}

export const MariaDBDisconnect = async () => {
	console.info('[MariaDB] Try close connection to database... ')
	try {
		await sequelize.close()
		console.info('[MariaDB] OK: MariaDB connection has been closed successfully.')
	} catch (e) {
		const catchMex = '[MariaDB] FAIL: Unable to close the database connection: '
		Sentry.captureException(e, {
			extra: { detail: 'Error during database disconnection' }
		})
		throw {
			message: catchMex,
			shutdown: true
		}
	}
}
