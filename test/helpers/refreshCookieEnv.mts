/**
 * Root hooks for `REFRESH_COOKIE_HOST_PREFIX`. Import for the side effect (`import '../helpers/refreshCookieEnv.mjs'`).
 *
 * Why: env file of a tree may set the var → spec pinning the single `set` call or the name `refresh_token` would go red there.
 * Root hooks → registered once per run (module cache), every test starts with var unset, saved value back after each test.
 * Set the var inside `it` or `beforeEach`, never `before`: the root `beforeEach` deletes it first.
 */
const NAME = 'REFRESH_COOKIE_HOST_PREFIX'

let saved: string | undefined

beforeEach(() => {
	saved = process.env[NAME]
	delete process.env[NAME]
})

afterEach(() => {
	// undefined assigned to process.env become literal 'undefined' string → delete instead
	if (saved === undefined) {
		delete process.env[NAME]
	} else {
		process.env[NAME] = saved
	}
})

/** Set the var for the rest of the test; `undefined` → unset. Root `afterEach` restore the original. */
export function setRefreshCookieMode(value: string | undefined): void {
	if (value === undefined) {
		delete process.env[NAME]
	} else {
		process.env[NAME] = value
	}
}
