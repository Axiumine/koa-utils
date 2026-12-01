import type { TRefreshCookieName } from '@private/lib/refreshCookieMode.mjs'

export type ICookies = {
	set(key: 'access_token' | TRefreshCookieName, value: string, options: Options): void
	get(key: 'access_token' | TRefreshCookieName): string | undefined
}
type Options = {
	httpOnly?: boolean
	sameSite?: string
	secure?: boolean
	path?: string
	expirationDate?: number
	maxAge?: number
}
