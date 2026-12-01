import type { ISendOptions } from './abortOptions.mjs'

/**
 * The arguments that follow the command in `client.send(command, ...sendArguments(options))`: none when there are no
 * options, the options when there are. A call without a limit hands the SDK the one argument it got before there were
 * any limits, not an explicit `undefined` as a second.
 *
 * @param options what `abortOptions` answered: `abortSignal` of the call, or `undefined` for none
 */
export function sendArguments(options: ISendOptions | undefined): [options?: ISendOptions] {
	return options === undefined ? [] : [options]
}
