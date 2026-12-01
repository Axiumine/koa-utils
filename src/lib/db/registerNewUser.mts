import { tokenDigest } from '@lib/access/tokenDigest.mjs'
import { emailHash } from '@lib/emailHash.mjs'
import { encryptPassword } from '@lib/encryptPassword.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { ClientSession, Types } from 'mongoose'

/**
 * Create the pending account row of a sign-up and return the raw activation token to mail.
 * The row stores `tokenDigest(token)` in `account.email.hash`, never the token itself.
 */
export async function registerNewUser(uEmail: string, password: string, session: ClientSession) {
	const userId = new Types.ObjectId()
	const nowDt = new Date()
	const hashConfirmEmail = emailHash()
	const pwd = await encryptPassword(password)

	const newUsers = [
		{
			_id: userId,
			login: {
				email: uEmail,
				password: pwd
			},
			account: {
				email: {
					valid: false,
					dateLastReq: nowDt,
					requestTimes: 1,
					hash: tokenDigest(hashConfirmEmail)
				},
				registrationDate: nowDt
			}
		}
	]

	await UserBase.create(newUsers, { session })
	return hashConfirmEmail
}
