import { assertWholeNumber } from '@private/files/assertWholeNumber.mjs'

/** The longest delay a Node.js timer takes: a longer one fires at once. */
const LONGEST_DELAY = 2_147_483_647

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ signal: maybeSignal }` */
/** What the four calls of `s3/` that send a request take besides their own fields. */
export interface ICallLimits {
	signal?: AbortSignal | undefined
	timeoutMs?: number | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

/** The second argument of `client.send`. */
export interface ISendOptions {
	abortSignal: AbortSignal
}

/**
 * The second argument of `client.send` for one call: a signal that aborts when the signal of the caller does, when
 * `timeoutMs` have passed since this function was called, or when `ownSignal` (the signal of a controller the caller of
 * this function keeps itself) does. `undefined` when none of the three is set, so that a call without a limit hands the
 * SDK exactly what it got before there were any (see `sendArguments`). The one exception is `putObject` with a file
 * stream, whose `sendFileStream` always passes its own signal as `ownSignal`, so its options are never `undefined`.
 *
 * @param limits    `signal` and `timeoutMs` of the input of the call
 * @param ownSignal a signal the call aborts itself
 * @throws TypeError when `timeoutMs` is not a whole number from 1 to 2147483647, or when `signal` is not an `AbortSignal`
 */
export function abortOptions(limits: ICallLimits, ownSignal?: AbortSignal): ISendOptions | undefined {
	const { signal, timeoutMs } = limits
	if (timeoutMs !== undefined) assertWholeNumber(timeoutMs, 'timeoutMs', LONGEST_DELAY)

	const signals = [signal, timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs), ownSignal].filter(
		(candidate) => candidate !== undefined
	)
	return signals.length === 0 ? undefined : { abortSignal: AbortSignal.any(signals) }
}
