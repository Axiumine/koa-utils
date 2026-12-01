import { createGlbIo } from '@private/glb/glbIo.mjs'
import { emptyStats, rejected } from '@private/glb/glbStats.mjs'
import { inspectGlbJson } from '@private/glb/inspectGlbJson.mjs'
import { parseGlbJson } from '@private/glb/parseGlbJson.mjs'
import { resolveGlbPolicy } from '@private/glb/resolveGlbPolicy.mjs'
import { rewriteGlb } from '@private/glb/rewriteGlb.mjs'
import { validateKhronos } from '@private/glb/validateKhronos.mjs'
import { verifyGlbOutput } from '@private/glb/verifyGlbOutput.mjs'

import { checkGlbContainer } from './checkGlbContainer.mjs'
import type { IGlbPolicy } from './GLB_POLICY_DEFAULTS.mjs'
import type { IGlbSanitiseResult } from './IGlbSanitiseResult.mjs'

/**
 * Check a GLB for hostile content and write a clean copy. In this order, and the first stage that finds a problem ends it:
 *
 * 1. the container: `glTF` magic, version 2, declared length, chunk layout, size ({@link checkGlbContainer});
 * 2. the JSON chunk parses as one JSON object, nested no deeper than 64 levels, with no number outside the range of a
 *    double (`1e400`);
 * 3. the policy: every size, offset and index is a non-negative integer, no external or `data:` URI, only allowed
 *    extensions, counts, the depth of the node hierarchy, no scene that names a node twice, triangles, vertices,
 *    accessors (sparse ones too) and the bytes they take together, buffer bytes, the bytes of the images, and the size of
 *    every texture read from its header (width, height, and for KTX2 no depth, layers or cube faces, and no level that
 *    inflates to more than its texels can hold) before anything decodes it;
 * 4. the Khronos glTF Validator: any error rejects, and so does a report that stays cut short at its message limit after
 *    a second run that ignores the kinds of message that filled the first list;
 * 5. the rewrite through glTF Transform: meshopt data is decoded (bad data rejects), `extras` (`asset.extras` too, and a
 *    morph target name that is not a string, because the writer builds `extras.targetNames` from those names),
 *    unknown extensions and unused data are dropped, PNG, JPEG and WebP textures are re-encoded with `sharp`, one embedded
 *    buffer is written. A step of the write that fails is `REWRITE_FAILED`, not a throw (`asset.copyright` is kept);
 * 6. the new file goes through the validator and the decoder once more.
 *
 * A hostile file never throws: it gives `{ accepted: false, reasons, stats }`. Only misuse throws (`TypeError` for
 * input that is not a `Uint8Array` or for an invalid option, `RangeError` for an extension the sanitiser cannot rewrite).
 * This function does not scan for viruses: call `scanVirus` on the stored file as well.
 *
 * The sanitised file is not bounded by `maxBytes`, which limits the file that comes in. Every accessor is written once
 * more by itself, also when several share bytes, so a small file can give a sanitised one many times its size, up to
 * what `maxAccessorBytes` and the image limits allow. A caller that serves or stores the result under a size bound
 * checks `result.glb.length` (or `result.stats.outputBytes`) itself, and may lower `maxAccessorBytes`.
 *
 * Mind the load: the call runs on the main thread, all of it, with no deadline and no limit on the number of calls that
 * run at once. One call can hold far more memory than the file has bytes (a JSON chunk of 4 MiB that is one flat list of
 * 1 390 000 empty texture samplers is accepted and holds about 1.7 GiB, about 400 bytes for every byte of JSON), and the
 * validator and the reader keep the event loop busy for the whole of it. The policy counts only what its fields name:
 * every other collection (scenes, skins, cameras, texture samplers, buffer views, the primitives of a mesh, animation
 * samplers and channels) is bounded only by the 4 MiB limit of the JSON chunk. The work also grows with products of such
 * counts, inside every default limit, and the shapes that follow are the ones measured, not a closed list: scenes that
 * name the same node (the validator walks
 * the subtree below it for every scene: 500 scenes over one root of 10 000 nodes, 86 KB of JSON, cost about 2.4 s and
 * 1.9 GiB, and about 3000 of them use up the default V8 heap and abort the process, which nothing in the process can
 * catch; glTF Transform takes time that grows with the square of the number of scenes that share a node, 40 000 scenes
 * that name one node, 560 KB, took 46 to 69 s; scenes that each have a node of their own are cheap), scene roots that
 * have the same child (the validator walks the subtree below it once per root before it refuses the second parent: 5000
 * roots over one node with 4900 leaves below it, 163 KB, took 1.2 to 1.6 s, and the same roots listed by 20 scenes,
 * 617 KB, 23 to 29 s), objects that share the data of a big accessor (the policy counts an accessor once, and the
 * validator reads its data again for every primitive, animation sampler or skin that uses it; the triangle and vertex
 * limits count a mesh once per node that instances it, so a mesh no node uses counts as nothing: 2000 such primitives
 * over one index accessor of 1 000 000 elements, 102 KB, took about 5.3 s, 400 samplers over one input accessor of
 * 1 000 000 elements, 10 KB of JSON, about 3.4 s, and 2000 skins over one inverse bind matrix accessor of 100 000
 * matrices, 78 KB, about 5.9 s, each in step with the number of objects), and the validator's work for the joints of a
 * skin grows with the depth of the hierarchy (1000 skins of 255 joints over a chain of 256 nodes took about 3.9 s).
 * `maxNodes`, `maxNodeDepth`, `maxMeshes`, `maxAnimations` and `maxTriangles` do not bound these; a scene that names the
 * same node twice is refused before the validator, and that check is not optional (the validator is asked for 20 000
 * messages). The caller bounds the number of concurrent calls (a queue or a limiter) and the request rate, and runs the
 * call in a worker thread or another process if an out-of-memory abort is not acceptable; this function does not.
 *
 * @param input the whole GLB file
 * @param options the limits and the extension list; see {@link IGlbPolicy}. Every field has a safe default.
 */
export async function sanitiseGlb(input: Uint8Array, options: Partial<IGlbPolicy> = {}): Promise<IGlbSanitiseResult> {
	const policy = resolveGlbPolicy(options)
	if (!(input instanceof Uint8Array)) {
		throw new TypeError('sanitiseGlb: input must be a Uint8Array or a Buffer')
	}
	// One private copy: glTF Transform reads from offset 0 of the underlying buffer, so a view or a pooled Buffer would
	// fail to read. It also freezes what every stage sees if the caller changes its array while this call awaits.
	const bytes = new Uint8Array(input)
	const stats = emptyStats(bytes.length)
	const container = checkGlbContainer(bytes, policy)
	if (!container.ok) {
		return rejected([container.reason], stats)
	}
	const parsed = parseGlbJson(container.json)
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
	const problems = await verifyGlbOutput(io, rewritten.glb)
	if (problems.length > 0) {
		return rejected(problems, stats)
	}
	stats.outputBytes = rewritten.glb.length
	return { accepted: true, glb: rewritten.glb, reasons: [], stats }
}
