import { readFile, rm, stat, writeFile } from 'node:fs/promises'

import { tooLargeReason } from '@private/glb/glbReason.mjs'
import { emptyStats, rejected } from '@private/glb/glbStats.mjs'
import { resolveGlbCall } from '@private/glb/resolveGlbCall.mjs'
import { inGlbTurn, runSanitiseGlb } from '@private/glb/runSanitiseGlb.mjs'

import type { IGlbPolicy } from './GLB_POLICY_DEFAULTS.mjs'
import type { IGlbSanitiseResult } from './IGlbSanitiseResult.mjs'
import type { ISanitiseGlbOptions } from './sanitiseGlb.mjs'

/** Delete `filePath` and give no error: this runs while another error is on its way to the caller, which must reach it. */
const removeQuietly = (filePath: string): Promise<void> => rm(filePath, { force: true }).catch(() => undefined)

/**
 * Run `work`. When it throws, delete `filePath` first and throw the same error again, so that a file that was neither
 * sanitised nor refused cleanly never stays on disk: the upload is hostile until it has been through `sanitiseGlb`, and a
 * file that a failed write has cut short is no GLB at all.
 */
async function removingOnFailure<T>(filePath: string, work: () => Promise<T>): Promise<T> {
	try {
		return await work()
	} catch (error) {
		await removeQuietly(filePath)
		throw error
	}
}

/**
 * Wait for a turn, read the file, then sanitise it. The read is inside the turn, so a call that waits holds no bytes. A
 * failure to read leaves the file where it is, as `fs` reports it. A throw out of the sanitiser deletes it: no stage is
 * meant to throw on hostile data, so a throw means the file was never judged. So does a full line, which throws before
 * the file is read: an upload that was not looked at does not stay on disk, as `uploadTempPdf` does for a full line of
 * PDF files.
 */
async function readThenSanitise(
	filePath: string,
	policy: IGlbPolicy,
	timeout: number,
	maxWaiting: number
): Promise<IGlbSanitiseResult> {
	// an object, because the flag is set inside the task and read in the catch
	const progress = { turn: false }
	try {
		return await inGlbTurn(async () => {
			progress.turn = true
			// eslint-disable-next-line security/detect-non-literal-fs-filename -- same caller-owned path as the stat in sanitiseGlbFile
			const bytes = await readFile(filePath)
			return removingOnFailure(filePath, () => runSanitiseGlb(bytes, policy, timeout))
		}, maxWaiting)
	} catch (error) {
		if (!progress.turn) {
			await removeQuietly(filePath)
		}
		throw error
	}
}

/**
 * `sanitiseGlb` on a stored upload, for the temp file `storeUploadAsTemp` wrote. A file bigger than `maxBytes` is
 * refused from its size, before one byte is read. The call takes one place of the line of `sanitiseGlb` (the same line,
 * four threads at once and `maxWaiting` waiting) for the read and the work together, so a call that waits holds no bytes.
 *
 * - accepted: the sanitised bytes replace the file at `filePath`, so the path stays valid for the mover.
 * - rejected: the file is deleted, like the extension and MIME validators do, so a hostile upload never stays on disk.
 *   That holds for a file refused for its work too (`OUT_OF_MEMORY`, `TIMEOUT`) and for one over `maxOutputBytes`: the
 *   stored file is not replaced by a result that was refused.
 * - an error while sanitising, or while writing the sanitised bytes (a full disk, `ENOSPC`): the file is deleted too, as
 *   well as `rm` can, and the original error is thrown again. The write truncates the file before it writes, so a failed
 *   write leaves a cut-off GLB, and a file whose sanitising threw was never judged.
 * - a full line (`maxWaiting` calls already wait): the file is deleted too, `Error('Too many GLB files are waiting to be
 *   sanitised')` is thrown, and the file was not looked at. That is the load on this process and says nothing about the
 *   file: the caller answers the upload with a busy answer, and the user sends the file again. `uploadTempPdf` does the
 *   same for a full line of PDF files.
 *
 * Throws only on misuse (an invalid option), when the file cannot be read (the file is then left where it is), or on the
 * failures above, as `fs` does. A hostile file gives a rejected result. Run `scanVirus` on the file before this call: the
 * sanitiser looks at structure, not at signatures.
 *
 * The sanitised file is bounded by `maxOutputBytes`, which defaults to twice `maxBytes`, and it replaces the stored file
 * only when it is within it: see `sanitiseGlb`.
 *
 * @param filePath the temp file
 * @param options the limits and the extension list, see {@link IGlbPolicy}, and `timeout` and `maxWaiting`: as for
 * `sanitiseGlb`
 */
export async function sanitiseGlbFile(filePath: string, options: ISanitiseGlbOptions = {}): Promise<IGlbSanitiseResult> {
	const { policy, timeout, maxWaiting } = resolveGlbCall(options)
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the caller names a temp file it stored itself, nothing here builds the path from request data
	const { size } = await stat(filePath)
	const result =
		size > policy.maxBytes
			? rejected([tooLargeReason(size, policy.maxBytes)], emptyStats(size))
			: await readThenSanitise(filePath, policy, timeout, maxWaiting)
	if (result.accepted) {
		// eslint-disable-next-line security/detect-non-literal-fs-filename -- same caller-owned path as the stat above
		await removingOnFailure(filePath, () => writeFile(filePath, result.glb))
	} else {
		await rm(filePath, { force: true })
	}
	return result
}
