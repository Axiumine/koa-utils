import { checkGlbContainer } from '../../files/checkGlbContainer.mjs'
import type { IGlbPolicy } from '../../files/GLB_POLICY_DEFAULTS.mjs'
import type { IGlbSanitiseResult } from '../../files/IGlbSanitiseResult.mjs'
import { createGlbIo } from './glbIo.mjs'
import { limitReasons } from './glbReason.mjs'
import { emptyStats, rejected } from './glbStats.mjs'
import { inspectGlbJson } from './inspectGlbJson.mjs'
import { parseGlbJson } from './parseGlbJson.mjs'
import { rewriteGlb } from './rewriteGlb.mjs'
import { validateKhronos } from './validateKhronos.mjs'
import { verifyGlbOutput } from './verifyGlbOutput.mjs'

/**
 * The stages of `sanitiseGlb`, in their fixed order, for a policy that is already resolved. It runs in the worker thread
 * that `sanitiseGlb` starts (the specs call it in this thread, where the test run can measure it). A hostile file gives
 * `{ accepted: false, reasons, stats }` and does not throw, with one exception: a chain of nodes so deep that the validator
 * runs out of stack (about 40 000 levels, which takes `maxNodes` and `maxNodeDepth` raised) raises `Error('Stack Overflow')`,
 * with the property `dartException`, outside every `try` of the validator, so no stage here can catch it and the thread ends
 * with it. `runSanitiseGlb` turns exactly that error into a `VALIDATOR_FAILED` refusal, so `sanitiseGlb` itself never throws
 * on a hostile file.
 *
 * `bytes` must be an array of its own: it starts at offset 0 of its buffer, which nobody else holds. glTF Transform reads
 * from offset 0 of the underlying buffer, so a view or a pooled `Buffer` would fail with `READ_FAILED`, and what the
 * caller of `sanitiseGlb` changes after the call must not reach it. `sanitiseGlb` makes that copy.
 *
 * @param bytes the whole GLB file
 * @param policy the resolved policy
 */
export async function sanitiseGlbPipeline(bytes: Uint8Array, policy: IGlbPolicy): Promise<IGlbSanitiseResult> {
	const stats = emptyStats(bytes.length)
	const container = checkGlbContainer(bytes, policy)
	if (!container.ok) {
		return rejected([container.reason], stats)
	}
	const parsed = parseGlbJson(container.json, policy.maxJsonObjects)
	if (parsed.json === null) {
		return rejected(parsed.reasons, stats)
	}
	const violations = inspectGlbJson(parsed.json, container.bin, policy, stats)
	if (violations.length > 0) {
		return rejected(violations, stats)
	}
	const invalid = await validateKhronos(bytes)
	if (invalid.length > 0) {
		return rejected(invalid, stats)
	}
	const io = await createGlbIo(policy.allowedExtensions)
	const rewritten = await rewriteGlb(io, bytes, policy, stats)
	if (rewritten.glb === null) {
		return rejected(rewritten.reasons, stats)
	}
	// before the check of the output, which runs the validator again: a file over the limit is not worth that work
	const oversize = limitReasons('maxOutputBytes', 'the sanitised file', rewritten.glb.length, policy.maxOutputBytes)
	if (oversize.length > 0) {
		return rejected(oversize, stats)
	}
	const problems = await verifyGlbOutput(io, rewritten.glb)
	if (problems.length > 0) {
		return rejected(problems, stats)
	}
	stats.outputBytes = rewritten.glb.length
	return { accepted: true, glb: rewritten.glb, reasons: [], stats }
}
