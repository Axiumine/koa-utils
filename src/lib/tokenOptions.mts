import { loadEnv } from '@private/lib/loadEnv.mjs'

loadEnv()

const baseOptions = {
	httpOnly: true,
	sameSite: 'Strict',
	secure: false // rewrite a true in Nginx !
}

export const accessTokenOptions = {
	...baseOptions
	//  path: '/resource-api',
}
export const refreshTokenOptions = {
	...baseOptions
	//  path: '/authorization-api',
} /* c8 ignore next */
