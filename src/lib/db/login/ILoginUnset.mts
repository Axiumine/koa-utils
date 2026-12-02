/**
 * @deprecated Wrong shape for an `$unset`: the nested `login` object makes Mongoose `$unset` the whole `login` field,
 * and `rememberMe` is stored at `account.rememberMe`, not under `login`. Use {@link ILoginUnsetPaths}, which uses a
 * dotted key.
 */
export interface ILoginUnset {
	login?: {
		rememberMe: number
	}
}
