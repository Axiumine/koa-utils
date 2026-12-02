/**
 * The counters the pool factory increments:
 *
 * - `db_pool_idle_client_errors_total`: an idle client of the pool emitted an `error` event.
 * - `db_pool_connect_failures_total`: a connection, its login or its session check failed, or the driver could not
 *   build a client (reasons `CONNECT_TIMEOUT`, `CONNECT_FAILED`, `TIMEZONE_NOT_UTC`).
 * - `db_pool_checkout_timeouts_total`: a request waited for a free client for `checkoutTimeoutMs` and gave up (reason
 *   `CHECKOUT_TIMEOUT`). A separate name on purpose: a saturated pool is not a failing database.
 */
export type IPoolCounterName =
	'db_pool_idle_client_errors_total' | 'db_pool_connect_failures_total' | 'db_pool_checkout_timeouts_total'
