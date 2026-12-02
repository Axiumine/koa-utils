import { expect } from 'chai'

/**
 * Hooks + asserts for `REDIS_KEY`.
 *
 * Since 12.0.0 unset `REDIS_KEY` throw at every key builder. CI has no env file → var unset → spec reaching a key builder
 * must set it itself. Env file of a tree may set it too → never rely on it.
 * `process.env.X = undefined` store string 'undefined' → delete instead, same trap as `nodeEnv.mts`.
 */
const NAME = 'REDIS_KEY'

/** Exact text of the error of an unset `REDIS_KEY`. Names var only, never a value. */
export const REDIS_KEY_UNSET_MESSAGE =
	'[Redis] REDIS_KEY is not set. Set it to a key prefix such as "app:" (an empty string means no prefix).'

/**
 * Call first thing inside a `describe`: every test of it (nested describes too) run with `REDIS_KEY=value`, saved value
 * back after each test. Scoped to the describe, not root hooks → a spec that forget the call fail on its own.
 */
export function useRedisKey(value = 'app:'): void {
	let saved: string | undefined

	beforeEach(() => {
		saved = process.env[NAME]
		process.env[NAME] = value
	})

	afterEach(() => {
		if (saved === undefined) {
			delete process.env[NAME]
		} else {
			process.env[NAME] = saved
		}
	})
}

/** Unset the var for the rest of the test. `useRedisKey` hook put the original back. */
export function unsetRedisKey(): void {
	delete process.env[NAME]
}

/**
 * Assert `error` is the plain error of an unset `REDIS_KEY`: fixed text, no `status` (Koa handler answer 500), no extra
 * member that could carry a value. Exact text → no other env value can sit in it.
 */
export function expectRedisKeyUnset(error: unknown): void {
	expect(error).to.be.instanceOf(Error)
	expect((error as Error).message).to.equal(REDIS_KEY_UNSET_MESSAGE)
	expect(Object.getPrototypeOf(error)).to.equal(Error.prototype)
	expect(Object.keys(error as object)).to.deep.equal([])
}
