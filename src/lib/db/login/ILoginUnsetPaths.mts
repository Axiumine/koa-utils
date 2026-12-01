/**
 * Payload of an `$unset` that removes the remember-me flag, keyed by dotted path:
 * `{ $unset: { 'account.rememberMe': 1 } }`. MongoDB ignores the value; `1` is the convention.
 *
 * `rememberMe` lives at `account.rememberMe`, not under `login`. Never nest the key (`{ login: { rememberMe } }`):
 * Mongoose then sends an `$unset` of the whole `login` field. One update must not `$set` and `$unset` the same path
 * (MongoDB refuses two operators on one path).
 */
export interface ILoginUnsetPaths {
	'account.rememberMe'?: number
}
