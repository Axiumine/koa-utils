/**
 * Payload of a `$set` that updates single fields of a user's login state, keyed by dotted path:
 * `{ $set: { 'login.lastLogin': new Date() } }` changes `login.lastLogin` and touches no other field.
 *
 * `rememberMe` lives at `account.rememberMe`, not under `login`. Never nest these keys (`{ login: { lastLogin } }`):
 * Mongoose then sends a `$set` of the whole `login` sub-document, which deletes `login.email` and `login.password`.
 */
export interface ILoginSetPaths {
	'login.firstLogin'?: Date
	'login.lastLogin'?: Date
	'account.rememberMe'?: boolean
}
