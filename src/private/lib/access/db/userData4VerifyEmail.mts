import { DEFAULT_VERIFY_EMAIL_PATHS, IVerifyEmailPaths, TAccessModel } from '@lib/access/accessPaths.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { EMAIL_CHECK_LINK } from '@private/lib/access/Constants.mjs'
import { buildProjection } from '@private/lib/access/pathTools.mjs'

export const createUserData4VerifyEmail = (model: TAccessModel, paths: IVerifyEmailPaths) =>
	async function userData4VerifyEmail(uEmail: string) {
		// Every field the guard chain reads must be listed. This is a .lean() read, so a field left out
		// of the projection is simply absent on the returned object, with no error — which is how a
		// missing requestTimes turned every wrong-hash attempt into a 500 under a green coverage gate.
		// `TAccessModel` is `Model<any>`, so the query result is `any`. A lean read is a plain object or null, and the
		// guard chain only ever walks it by path, so `object` is all that is promised to the callers.
		// Field name comes from the factory `paths` argument the consuming developer supplies at startup, never from request data.
		// nosemgrep: koa-utils.nosql-injection.dynamic-filter-key
		const user = (await model
			.findOne({ [paths.email]: uEmail })
			.select(buildProjection([paths.hash, paths.valid, paths.dateLastReq, paths.requestTimes, paths.deleted, paths.disabled]))
			.lean()) as object | null

		// Unknown address: refuse with the same redirect every other refused link gets, and report nothing. This route
		// is unauthenticated and unthrottled, and an unknown address is ordinary input (a typo, a scanner, a bot), so an
		// event per request would let anyone spend the consumer's Sentry quota and plant text of their choosing in
		// its monitoring data. A real fault on a real account is reported by `handleBadDB`.
		if (user === null) {
			throw new Error(EMAIL_CHECK_LINK)
		}
		return user
	}

/** Signature of the bound reader, for the modules that take it as a dependency. */
export type TUserData4VerifyEmail = ReturnType<typeof createUserData4VerifyEmail>

/** `UserBase`-bound default — the behaviour every existing consumer already imports. */
export const userData4VerifyEmail: TUserData4VerifyEmail = createUserData4VerifyEmail(UserBase, DEFAULT_VERIFY_EMAIL_PATHS)
