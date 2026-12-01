import { IContextLogin } from '@context/IContextLogin.mjs'
import { checkEmailLen } from '@lib/checkEmailLen.mjs'
import { checkPwdLen } from '@lib/checkPwdLen.mjs'
import { tryCatchRethrow } from '@lib/tryCatchRethrow.mjs'
import { checkUserLoginAuthorization } from '@private/graphQL/schema/mutations/checkUserLoginAuthorization.mjs'
import { ensureLoginStamp } from '@private/graphQL/schema/mutations/ensureLoginStamp.mjs'
import { issueLoginSession } from '@private/graphQL/schema/mutations/issueLoginSession.mjs'
import { updateLoginStatsRememberme } from '@private/graphQL/schema/mutations/updateLoginStatsRememberme.mjs'
import { LoginType } from '@stypes/LoginType.mjs'
import { GraphQLBoolean, GraphQLError, GraphQLNonNull, GraphQLString } from 'graphql'
import mongoose, { Types } from 'mongoose'

/** Arguments accepted by the `loginRememberme` mutation. Exported so a consumer re-exporting the bound mutation can name its type. */
export interface ILoginRemembermeArgs {
	email: string
	password: string
	rememberMe: boolean
}

export const loginRememberme = {
	description: 'login in platform with remember me flag',
	type: new GraphQLNonNull(LoginType),
	args: {
		email: { type: new GraphQLNonNull(GraphQLString) },
		password: { type: new GraphQLNonNull(GraphQLString) },
		rememberMe: { type: new GraphQLNonNull(GraphQLBoolean) }
	},
	async resolve(_: unknown, args: ILoginRemembermeArgs, ctx: IContextLogin) {
		const { email, password, rememberMe } = args

		const uEmail = email.toLowerCase().trim()
		checkEmailLen(uEmail)
		checkPwdLen(password)

		let accessToken = ''
		// assigned by the transaction callback; the cast stops TypeScript narrowing it to `null`, as it cannot see that assignment
		let login = null as { userId: Types.ObjectId; stamp: string } | null

		const session = await mongoose.startSession()
		try {
			// The callback may run more than once: the driver re-runs it when the commit fails with a
			// TransientTransactionError. It therefore holds only the checks, the read of the user's mark and the stats
			// update, never the Redis session or the cookie. Every run reads the mark again and the last run wins.
			await session.withTransaction(async () => {
				// search if the email exists
				const user = await checkUserLoginAuthorization(uEmail, password, session)
				// pwd valid. Order matters: the mark is read after the credentials and before the `lastLogin` write. That
				// write conflicts with a concurrent password reset, so a login that checked the old password aborts and
				// re-runs against the new one instead of committing next to the reset with a mark the reset replaces.
				const stamp = await ensureLoginStamp(user.userId)
				login = { userId: user.userId, stamp }
				await updateLoginStatsRememberme(user.userId, user.lastLogin, rememberMe, session)
			})

			// committed: the one place where the session is created, so each login mints exactly one token pair and one cookie
			if (login !== null) {
				accessToken = await issueLoginSession(ctx, login.userId, login.stamp)
			}
		} catch (e: unknown) {
			// A failed login is an expected GraphQLError and is answered, not reported. `tryCatchRethrow` reports any other error, once.
			tryCatchRethrow(e as GraphQLError | Error)
		} finally {
			await session.endSession()
		}

		return { accessToken }
	}
}
