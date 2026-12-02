/**
 * @deprecated Wrong shape for a `$set`: the nested `login` object makes Mongoose `$set` the whole `login` sub-document
 * (deleting `login.email` and `login.password`, or failing validation on the missing `password`), and `rememberMe` is
 * stored at `account.rememberMe`, so under `login` it is silently dropped. Use {@link ILoginSetPaths}, which uses
 * dotted keys.
 */
export interface ILoginSet {
	login?: {
		firstLogin?: Date
		lastLogin?: Date
		rememberMe?: boolean
	}
}
