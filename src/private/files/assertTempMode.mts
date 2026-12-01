import { assertFileMode } from './assertFileMode.mjs'

/**
 * Reject a `tempMode` of the uploaders that does not give the owner, the process itself, read and write (`0o600`), besides
 * being a file mode (`assertFileMode`). It is one rule for both uploaders, a decision and not a limit of every call:
 * `uploadTempImage` always writes (the WebP is created with the same mode) and `uploadTempPdf` writes the file in place when
 * `reEncode` is asked, while a PDF stored without `reEncode` is only read and would work with fewer bits. One rule keeps
 * the options of the two uploaders alike, and the refusal comes before the upload is read and names the option, instead of
 * showing up half way through a call as an error that does not.
 *
 * @param value the caller-supplied mode
 * @param name  option name, used in the error message
 * @throws TypeError when `value` is not a file mode, or lacks the read or write bit of the owner
 */
export function assertTempMode(value: number, name: string) {
	assertFileMode(value, name)
	if ((value & 0o600) !== 0o600) {
		throw new TypeError(`Invalid ${name}: the owner needs read and write access, so the mode must include 0o600`)
	}
}
