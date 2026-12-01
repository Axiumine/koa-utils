import { ILoginSetPaths } from '@lib/db/login/ILoginSetPaths.mjs'
import { ILoginUnsetPaths } from '@lib/db/login/ILoginUnsetPaths.mjs'

export function _buildLoginStatsUpdate(lastLogin: null | Date, rememberMe: boolean) {
	const now = new Date()

	// update last login
	const dbSet: ILoginSetPaths = {}
	const dbUnset: ILoginUnsetPaths = {}

	dbSet['login.lastLogin'] = now

	// set firstLogin if this is the first login.
	if (lastLogin === null) {
		dbSet['login.firstLogin'] = now
	} else {
		// not the first login
	}

	if (rememberMe) {
		dbSet['account.rememberMe'] = true
	} else {
		dbUnset['account.rememberMe'] = 1
	}

	return { dbSet, dbUnset }
}
