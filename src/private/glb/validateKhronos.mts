import validator from 'gltf-validator'

import type { IGlbReason } from '../../files/IGlbSanitiseResult.mjs'
import { MAX_REASONS } from './glbReason.mjs'

type IValidate = typeof validator.validateBytes
type IOptions = NonNullable<Parameters<IValidate>[1]>
type IIssues = Awaited<ReturnType<IValidate>>['issues']

/**
 * Messages the validator collects before it stops, whatever their severity. Errors and warnings share the list, so a
 * file full of harmless warnings can push an error past the end: a report that hit this number is never trusted, see
 * `validateKhronos`. A real file can hit it with one kind of message and nothing wrong: a skinned mesh with a joint index
 * at zero weight gives one warning per vertex component, and two infos per node of a file at the default node limit give
 * 20 000. The number bounds what a hostile file costs: a 4.7 MB file of 400 000 unknown keys takes about 0.3 s and 40 to
 * 75 MB per run, against about 1.4 s and 365 MB for an unlimited run, and there are at most two runs.
 */
const MAX_ISSUES = 20_000

/**
 * The two reasons that do not come from a message of the validator. Each call makes a new object: a reason reaches the
 * caller in `result.reasons`, and a caller that edits one (a request id, a translated text) must not change the reason of
 * every later result.
 */
const validatorFailed = (): IGlbReason => ({ code: 'VALIDATOR_FAILED', message: 'the glTF Validator crashed on the file' })

const cutShort = (): IGlbReason => ({
	code: 'VALIDATOR_ERROR',
	message: `the glTF Validator stopped at ${MAX_ISSUES} issues and did not check the whole file`
})

/** The report of one run, or `null` when the validator crashed. */
async function report(validate: IValidate, glb: Uint8Array, options: IOptions): Promise<IIssues | null> {
	try {
		return (await validate(glb, options)).issues
	} catch {
		return null
	}
}

/**
 * True when the validator stopped at `MAX_ISSUES` and never looked at the rest of the file. The `truncated` flag says so;
 * a list that is full says so too, so a report without the flag is not read as complete.
 */
const isCutShort = (issues: IIssues): boolean => issues.truncated || issues.messages.length >= MAX_ISSUES

/**
 * What a listed error, or a count of errors the list lost, makes of a report. A report with neither has no reason here.
 */
function errorReasons(issues: IIssues): IGlbReason[] {
	const errors: IGlbReason[] = issues.messages
		.filter((issue) => issue.severity === 0)
		.slice(0, MAX_REASONS)
		.map((issue) => ({
			code: 'VALIDATOR_ERROR',
			message: `${issue.code}: ${issue.message}`,
			...(issue.pointer === undefined ? {} : { pointer: issue.pointer })
		}))
	return errors.length === 0 && issues.numErrors > 0
		? [{ code: 'VALIDATOR_ERROR', message: `the glTF Validator reported ${issues.numErrors} errors` }]
		: errors
}

/**
 * The distinct codes of the messages in a report, each once. Only called for a report without an error, and a validator
 * code has one severity (`ISSUES.md` of `gltf-validator` lists each once), so none of these codes can also be an error.
 */
const codesOf = (issues: IIssues): string[] => [...new Set(issues.messages.map((issue) => issue.code))]

/**
 * Run the Khronos glTF Validator on a whole GLB. Every error (severity 0) becomes a `VALIDATOR_ERROR` reason, up to
 * `MAX_REASONS`. Warnings, infos and hints never reject. A crash of the validator is `VALIDATOR_FAILED`, not a throw.
 *
 * A report the validator cut short at `MAX_ISSUES` messages without an error in it proves nothing: an error may sit in the
 * part that was skipped. Such a file is checked again with the codes that filled the first list ignored, so a skinned mesh
 * with thousands of harmless warnings is read to its end and an error behind them still shows. The file is refused as
 * `VALIDATOR_ERROR` only when the second report is cut short as well: the messages of the kinds the first list did not
 * hold reach `MAX_ISSUES` together, in whatever mix of kinds. The second run needs a validator that supports
 * `ignoredIssues`; one that does not ignores the option and only refuses more files, never fewer.
 *
 * @param glb the whole GLB file, container and chunks
 * @param validate the validator entry point, a parameter so a spec can make it fail
 */
export async function validateKhronos(
	glb: Uint8Array,
	validate: IValidate = (bytes, options) => validator.validateBytes(bytes, options)
): Promise<IGlbReason[]> {
	const first = await report(validate, glb, { maxIssues: MAX_ISSUES })
	if (first === null) {
		return [validatorFailed()]
	}
	const errors = errorReasons(first)
	if (errors.length > 0 || !isCutShort(first)) {
		return errors
	}
	const second = await report(validate, glb, { maxIssues: MAX_ISSUES, ignoredIssues: codesOf(first) })
	if (second === null) {
		return [validatorFailed()]
	}
	const again = errorReasons(second)
	return again.length === 0 && isCutShort(second) ? [cutShort()] : again
}
