import type { ICreatePoolOptions } from '@lib/PostgreSQL/pool/ICreatePoolOptions.mjs'
import { assertKnownKeys } from '@private/lib/assertKnownKeys.mjs'

// a Record, so that a new option of the interface does not compile until it is listed here, and is not refused as unknown
const KNOWN_OPTIONS: Record<keyof ICreatePoolOptions, true> = {
	driver: true,
	url: true,
	max: true,
	applicationName: true,
	logger: true,
	counter: true,
	connectTimeoutMs: true,
	keepAlive: true,
	keepAliveInitialDelayMs: true,
	checkoutTimeoutMs: true,
	requireTls: true
}

/**
 * Refuses the options of `createPool` that are not an object, and a key that `ICreatePoolOptions` does not list. A misspelt
 * `requireTLS` from plain JavaScript would otherwise leave the default (`false`) in force without a word, so a security
 * option would fail open.
 *
 * @throws TypeError `Invalid options: expected an object`, or `Unknown key in options: <key>`
 */
export function assertPoolKeys(options: unknown): void {
	assertKnownKeys(options, Object.keys(KNOWN_OPTIONS), 'options')
}
