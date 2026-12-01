const NOT_AN_ERROR = 'not an Error'
const UNREADABLE = 'unreadable error'

// `Error.isError` (ES2026) is in Node 24, the floor of `engines`, but the ES2023 lib of this repo does not type it yet
type TErrorWithIsError = ErrorConstructor & { isError: (value: unknown) => value is Error }

// An Error of this realm, or an Error of another one (a vm context, a Jest sandbox, a worker's host): `instanceof Error`
// is false across realms, the internal Error brand that `Error.isError` reads is not. A plain object with a `message`
// is neither, whatever it says.
const isError = (value: unknown): value is Error => value instanceof Error || (Error as TErrorWithIsError).isError(value)

// only a string is ever logged: a message, code or name that is anything else counts as missing
const text = (value: unknown): string => (typeof value === 'string' ? value : '')

// the messages of the errors an AggregateError holds, so `connect ECONNREFUSED ::1:1; connect ECONNREFUSED 127.0.0.1:1`.
// `errors` is read as an array, not by `instanceof AggregateError`, so an AggregateError of another realm counts too.
const innerMessages = (error: Error): string => {
	const { errors } = error as Error & { errors?: unknown }
	return Array.isArray(errors)
		? (errors as unknown[])
				.map((inner) => (isError(inner) ? text(inner.message) : ''))
				.filter(Boolean)
				.join('; ')
		: ''
}

/**
 * The text to log for a value that came out of a driver's `error` event, never empty:
 *
 * - a value that is not an `Error` is the fixed text `'not an Error'`. An `Error` of another realm (a `vm` context, a
 *   Jest sandbox) counts as one; an object that only looks like one (a `message` property and nothing more) does not;
 * - an `Error` is its `message`; when that is empty, the messages of the errors it holds (an `AggregateError`, of this
 *   realm or another), then its `code`, then its `name`.
 *
 * The fallbacks matter: since Node 20 a connect to a host with more than one address (`localhost`, any dual-stack name)
 * fails with an `AggregateError` whose own `message` is `''` and whose `code` is `ECONNREFUSED`, which is the commonest
 * outage there is. node-redis reports it through its `error` event. `pg` rejects `connect()` with it and emits no
 * `error` event for it, so the `pgClient` listener sees only the failures of a connection that was established.
 *
 * It never prints the value itself. A driver error object can carry connection settings, and a non-`Error` value could
 * be anything. It never throws either, because it runs inside an event listener: a value that cannot be read (a
 * getter that throws, a revoked `Proxy`) is the fixed text `'unreadable error'`.
 */
export const errorMessage = (error: unknown): string => {
	try {
		if (!isError(error)) {
			return NOT_AN_ERROR
		}
		const { code } = error as Error & { code?: unknown }
		return text(error.message) || innerMessages(error) || text(code) || text(error.name) || UNREADABLE
	} catch {
		return UNREADABLE
	}
}
