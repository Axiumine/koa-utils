import type { TRefreshCookieName } from '@private/lib/refreshCookieMode.mjs'

// the refresh cookie and its signature cookie, under either name `REFRESH_COOKIE_HOST_PREFIX` can give it
export type TCookieRefreshToken = {
	[Key in TRefreshCookieName | `${TRefreshCookieName}.sig`]?: string
}
