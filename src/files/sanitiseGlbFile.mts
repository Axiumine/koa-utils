import { readFile, rm, stat, writeFile } from 'node:fs/promises'

import { tooLargeReason } from '@private/glb/glbReason.mjs'
import { emptyStats, rejected } from '@private/glb/glbStats.mjs'
import { resolveGlbPolicy } from '@private/glb/resolveGlbPolicy.mjs'

import type { IGlbPolicy } from './GLB_POLICY_DEFAULTS.mjs'
import type { IGlbSanitiseResult } from './IGlbSanitiseResult.mjs'
import { sanitiseGlb } from './sanitiseGlb.mjs'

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
 * Read the file, then sanitise it. A failure to read leaves the file where it is, as `fs` reports it. A throw out of
 * `sanitiseGlb` deletes it: no stage is meant to throw on hostile data, so a throw means the file was never judged.
 */
async function readThenSanitise(filePath: string, policy: IGlbPolicy): Promise<IGlbSanitiseResult> {
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- same caller-owned path as the stat in sanitiseGlbFile
	const bytes = await readFile(filePath)
	return removingOnFailure(filePath, () => sanitiseGlb(bytes, policy))
}

/**
 * `sanitiseGlb` on a stored upload, for the temp file `storeUploadAsTemp` wrote. A file bigger than `maxBytes` is
 * refused from its size, before one byte is read.
 *
 * - accepted: the sanitised bytes replace the file at `filePath`, so the path stays valid for the mover.
 * - rejected: the file is deleted, like the extension and MIME validators do, so a hostile upload never stays on disk.
 * - an error while sanitising, or while writing the sanitised bytes (a full disk, `ENOSPC`): the file is deleted too, as
 *   well as `rm` can, and the original error is thrown again. The write truncates the file before it writes, so a failed
 *   write leaves a cut-off GLB, and a file whose sanitising threw was never judged.
 *
 * Throws only on misuse (an invalid option), when the file cannot be read (the file is then left where it is), or on the
 * failures above, as `fs` does. A hostile file gives a rejected result. Run `scanVirus` on the file before this call: the
 * sanitiser looks at structure, not at signatures.
 *
 * The sanitised file is not bounded by `maxBytes`, which limits the upload only, and it replaces the stored file without
 * a size check: see `sanitiseGlb`.
 *
 * @param filePath the temp file
 * @param options the limits and the extension list; see {@link IGlbPolicy}
 */
export async function sanitiseGlbFile(filePath: string, options: Partial<IGlbPolicy> = {}): Promise<IGlbSanitiseResult> {
	const policy = resolveGlbPolicy(options)
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the caller names a temp file it stored itself, nothing here builds the path from request data
	const { size } = await stat(filePath)
	const result =
		size > policy.maxBytes
			? rejected([tooLargeReason(size, policy.maxBytes)], emptyStats(size))
			: await readThenSanitise(filePath, policy)
	if (result.accepted) {
		// eslint-disable-next-line security/detect-non-literal-fs-filename -- same caller-owned path as the stat above
		await removingOnFailure(filePath, () => writeFile(filePath, result.glb))
	} else {
		await rm(filePath, { force: true })
	}
	return result
}
