// The code the mariadb driver gives to a connect that failed because a statement of `initSql` came back with an error.
const INIT_SQL_FAILED = 'ER_INITIAL_SQL_ERROR'

/**
 * `true` when a connect error says the server refused the `SET max_statement_time=...` statement that `MARIADB_TIMEOUT`
 * puts in `initSql`: a server that has no such variable (MySQL 8.4.13 was run) answers it with "Unknown system variable".
 *
 * Two facts of the Sequelize `ConnectionError` are read, and both have to hold. Its `parent` is the driver's fatal
 * error, whose `code` is `ER_INITIAL_SQL_ERROR` for any failed init statement: the code alone would take a refused
 * `SET time_zone` for the timeout. Its message ends with the text of the statement that failed, as
 * `sql: SET max_statement_time=1.5 - parameters:[]`, and that statement is what is tested, not the server's own error
 * text: a `SET time_zone` that the server aborts for running too long (errno 1969) names `max_statement_time` in the
 * server text too, and must not be taken for the timeout either.
 *
 * It never throws and answers `false` for any value: the shape of the error is read inside a `try`, so a `null` or
 * `undefined` rejection (a consumer hook can produce one), an error with no `parent` and a hostile object all end in
 * the `catch`.
 */
export const isRefusedStatementTimeout = (error: unknown): boolean => {
	try {
		const { code, message } = (error as { parent: { code: unknown; message: unknown } }).parent
		return code === INIT_SQL_FAILED && String(message).includes('sql: SET max_statement_time=')
	} catch {
		return false
	}
}
