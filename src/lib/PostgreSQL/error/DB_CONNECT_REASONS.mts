/**
 * The closed reasons of a connection that the pool refuses (see {@link DbConnectError}):
 *
 * - `URL_INVALID`: the connection string is not a `postgres://` or `postgresql://` URL the pool accepts.
 * - `CONNECT_TIMEOUT`: the connection, the login and the session check did not finish in `connectTimeoutMs`.
 * - `CONNECT_FAILED`: the driver or the server refused (refused connection, name not found, login refused, server
 *   shutting down), or the connection dropped (a reset or a close of the socket) before the session check ended, or the
 *   driver could not build the client at all (an unreadable `sslrootcert` file). `code` carries the short driver or
 *   SQLSTATE code when there is one.
 * - `TIMEZONE_NOT_UTC`: the session time zone is not `UTC`; the role-level `timezone` setting is missing or was
 *   overridden.
 * - `CHECKOUT_TIMEOUT`: the timer of `checkoutTimeoutMs` ran out while the request waited in the queue of a full pool,
 *   or while the connect opened for it was still running. It is the driver's timer, not a failed connection.
 */
export const DB_CONNECT_REASONS = [
	'URL_INVALID',
	'CONNECT_TIMEOUT',
	'CONNECT_FAILED',
	'TIMEZONE_NOT_UTC',
	'CHECKOUT_TIMEOUT'
] as const
