/**
 * The prefix of every Redis key this package builds: the value of `REDIS_KEY`, read at call time, never at import.
 *
 * An unset variable throws a plain `Error` that names the variable. Before 12.0.0 it built the keys with the literal prefix
 * `undefined` (`undefinedaccess:<uuid>`), so two applications that both left it unset shared one key space and a process
 * with the variable unset wrote its marks where the session process never read them. An empty string is a real value: it
 * means no prefix and is returned as it is.
 *
 * The message names the variable only, because it can reach an HTTP client through a Koa error handler that answers with
 * `err.message`: it never carries the value of any variable.
 *
 * @throws Error when `REDIS_KEY` is unset
 */
export const redisKeyPrefix = (): string => {
	const prefix = process.env['REDIS_KEY']
	if (prefix === undefined) {
		throw new Error('[Redis] REDIS_KEY is not set. Set it to a key prefix such as "app:" (an empty string means no prefix).')
	}

	return prefix
}
