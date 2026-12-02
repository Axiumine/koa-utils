/** The name of the refresh cookie when the `__Host-` prefix is off. Its signature cookie is `refresh_token.sig`. */
export const REFRESH_COOKIE_NAME = 'refresh_token'

/**
 * The name of the refresh cookie under the `__Host-` prefix. A browser accepts a cookie with this prefix only from the host
 * itself, over TLS, with `Path=/` and no `Domain`. Its signature cookie is `__Host-refresh_token.sig`.
 */
export const REFRESH_COOKIE_HOST_NAME = '__Host-refresh_token'

/** The two names the package gives the refresh cookie. */
export type TRefreshCookieName = typeof REFRESH_COOKIE_NAME | typeof REFRESH_COOKIE_HOST_NAME

/**
 * How the package names the refresh cookie:
 * - `off`: `refresh_token` only.
 * - `migrate`: the passage from `refresh_token` to `__Host-refresh_token`.
 * - `host`: `__Host-refresh_token` only.
 */
export type TRefreshCookieMode = 'off' | 'migrate' | 'host'

/**
 * Reads the environment variable `REFRESH_COOKIE_HOST_PREFIX` and answers the mode of the refresh cookie name. Call it at the
 * moment of use, never at module evaluation: a value read once would be frozen by the module cache and would be read before the
 * importers have run `loadEnv()`. This module imports nothing, `loadEnv` included, on purpose.
 *
 * An unset, empty or `false` variable is `off`, `migrate` is `migrate` and `true` is `host`.
 *
 * @returns the mode
 * @throws Error that names the variable and not its value, when it holds any other value (the comparison is exact: `TRUE` and ` true` are refused)
 */
export function refreshCookieMode(): TRefreshCookieMode {
	const value = process.env['REFRESH_COOKIE_HOST_PREFIX']
	if (value === undefined || value === '' || value === 'false') {
		return 'off'
	}
	if (value === 'migrate') {
		return 'migrate'
	}
	if (value === 'true') {
		return 'host'
	}
	throw new Error("REFRESH_COOKIE_HOST_PREFIX must be unset, empty, 'false', 'migrate' or 'true'")
}
