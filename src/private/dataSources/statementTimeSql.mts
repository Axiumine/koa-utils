// Largest value of max_statement_time, in ms: 31 536 000 s, one year. Above it the default sql_mode clamps the value with
// warning 1292, but a strict sql_mode (STRICT_ALL_TABLES, TRADITIONAL) refuses the SET with errno 1231 and the connect fails.
// Sending the maximum itself gives the same limit in both modes.
const MAX_STATEMENT_TIME_MS = 31_536_000_000

/**
 * The init statement that gives a connection a statement time limit, from `MARIADB_TIMEOUT` in milliseconds:
 * `SET max_statement_time=<seconds>`, `1500` as `1.5`, `5000` as `5`. A value above the maximum of the server,
 * 31 536 000 000 ms (one year), is sent as that maximum, `31536000`.
 *
 * The cap is the server's own bound, not a limit of this package. MariaDB 12.3.4 clamps a larger value with warning 1292
 * under its default `sql_mode`, and refuses it with errno 1231 under `STRICT_ALL_TABLES` and `TRADITIONAL`; a refused
 * init statement fails every connect. So the same limit is sent in every mode.
 *
 * The caller passes a whole number above zero: `0` means no limit and sends no statement.
 */
export const statementTimeSql = (milliseconds: number): string =>
	`SET max_statement_time=${Math.min(milliseconds, MAX_STATEMENT_TIME_MS) / 1000}`
