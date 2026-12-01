import type { IDbDriver } from '@lib/PostgreSQL/pool/IDbDriver.mjs'
import type { IPoolCounter } from '@lib/PostgreSQL/pool/IPoolCounter.mjs'
import type { IPoolEvents } from '@lib/PostgreSQL/pool/IPoolEvents.mjs'
import type { IPoolLogger } from '@lib/PostgreSQL/pool/IPoolLogger.mjs'

/** The options of `createPool`. */
export interface ICreatePoolOptions<TPool extends IPoolEvents = IPoolEvents> {
	/** The node-postgres module. */
	readonly driver: IDbDriver<TPool>
	/**
	 * The connection string, `postgres://role@host:port/database`, with a password after the role and a colon and an
	 * optional query of `sslmode` and `sslrootcert`. The password may be left out when the server trusts the connection.
	 * `createPool` forwards `sslmode` as it is given and does not require TLS: a URL with no `sslmode` (the driver then
	 * reads `PGSSLMODE`), `sslmode=disable` or `sslmode=no-verify` is accepted, and the connection is then in clear or open
	 * to a man in the middle. A service that needs verified TLS checks the URL with `databaseUrlReason` first.
	 */
	readonly url: string
	/** The most connections the pool opens; a whole number from 1. */
	readonly max: number
	/** The `application_name` of every session, at most 63 characters of `A-Z a-z 0-9 _ . : -`. */
	readonly applicationName: string
	/** The logger of the service; the factory writes the idle-client errors and the connect failures to it. */
	readonly logger: IPoolLogger
	/** Where the factory counts. Default: nowhere. */
	readonly counter?: IPoolCounter
	/**
	 * Deadline of the connect, login and session check, in milliseconds; a whole number from 1 to 2147483647. Default
	 * `DEFAULT_CONNECT_TIMEOUT_MS`.
	 */
	readonly connectTimeoutMs?: number
	/** TCP keepalive on pooled connections. Default `true`. */
	readonly keepAlive?: boolean
	/** Idle time before the first keepalive probe, in milliseconds. Default `DEFAULT_KEEPALIVE_INITIAL_DELAY_MS`. */
	readonly keepAliveInitialDelayMs?: number
	/**
	 * How long a checkout may take, in milliseconds; a whole number greater than `connectTimeoutMs`, at most 2147483647.
	 * `connectTimeoutMs` is `DEFAULT_CONNECT_TIMEOUT_MS` (5000) when it is not given, so a value of 5000 or less needs a
	 * smaller `connectTimeoutMs` too.
	 * It is the `connectionTimeoutMillis` setting of the driver, whose timer starts when the request is queued behind a
	 * full pool and runs through the connect that follows: it measures the wait for a free client plus the connect.
	 * Default: not set, and a checkout then waits for ever; the deadline of `connectTimeoutMs` covers only the opening of
	 * a connection, never a request that waits in the queue. A checkout that times out rejects with the driver's own
	 * `Error` (`timeout exceeded when trying to connect`), not a `DbConnectError`. A request that waited before its
	 * connect began can reach this timeout while the connect is still running, and then fails with that `Error`, whatever
	 * becomes of the connect: it fails on its own deadline (counted and logged), or, if it finishes, the client goes idle.
	 */
	readonly checkoutTimeoutMs?: number
}
