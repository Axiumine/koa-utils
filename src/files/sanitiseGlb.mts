import { resolveGlbCall } from '@private/glb/resolveGlbCall.mjs'
import { inGlbTurn, runSanitiseGlb } from '@private/glb/runSanitiseGlb.mjs'

import type { IGlbPolicy } from './GLB_POLICY_DEFAULTS.mjs'
import type { IGlbSanitiseResult } from './IGlbSanitiseResult.mjs'

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ timeout: maybeValue }` */
/** The options of a call that are not limits of the file: how long the work may take and how many calls may wait. */
export interface IGlbCallOptions {
	/** milliseconds the work on one file may take, waiting for a turn not counted. A whole number from 1 to 2 147 483 647. Default 30 000 */
	timeout?: number | undefined
	/** calls that may wait for a turn: a call that finds this many waiting throws at once. A whole number, at least 1. Default 100 */
	maxWaiting?: number | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

/** The limits of {@link IGlbPolicy}, each one optional, and the options of the call, see {@link IGlbCallOptions}. */
export type ISanitiseGlbOptions = Partial<IGlbPolicy> & IGlbCallOptions

/**
 * Check a GLB for hostile content and write a clean copy. In this order, and the first stage that finds a problem ends it:
 *
 * 1. the container: `glTF` magic, version 2, declared length, chunk layout, size ({@link checkGlbContainer});
 * 2. the JSON chunk parses as one JSON object, nested no deeper than 64 levels, holding no more than `maxJsonObjects`
 *    arrays and objects (counted on the text, before it is parsed), with no number outside the range of a double
 *    (`1e400`);
 * 3. the policy: every size, offset and index is a non-negative integer, no external or `data:` URI, only allowed
 *    extensions, counts (scenes included), the depth of the node hierarchy, no scene that names a node twice, triangles, vertices,
 *    accessors (sparse ones too) and the bytes they take together, buffer bytes, the bytes of the images, and the size of
 *    every texture read from its header (width, height, and for KTX2 no depth, layers or cube faces, and no level that
 *    inflates to more than its texels can hold) before anything decodes it;
 * 4. the Khronos glTF Validator: any error rejects, and so does a report that stays cut short at its message limit after
 *    a second run that ignores the kinds of message that filled the first list;
 * 5. the rewrite through glTF Transform: meshopt data is decoded (bad data rejects), `extras` (`asset.extras` too, and a
 *    morph target name that is not a string, because the writer builds `extras.targetNames` from those names),
 *    unknown extensions and unused data are dropped, PNG, JPEG and WebP textures are re-encoded with `sharp`, one embedded
 *    buffer is written. A step of the write that fails is `REWRITE_FAILED`, not a throw (`asset.copyright` is kept);
 * 6. the new file is no bigger than `maxOutputBytes`;
 * 7. the new file goes through the validator and the decoder once more.
 *
 * All of it runs in a worker thread that this call starts and ends, so the event loop is not blocked and the memory of
 * the work is released with the thread (a thread costs about 70 to 80 ms and about 21 MB for every file, also a small one,
 * which took about 1 ms on the main thread). The
 * heap of JavaScript of the thread is limited to 256 MB, and the work to `timeout` (30 000 ms by default): a file that
 * needs more of either is refused as `OUT_OF_MEMORY` or `TIMEOUT`, as a result and not as a throw. At most four threads
 * run at once in a process (one per core on a smaller machine). Further calls wait, `maxWaiting` of them at most (100 by
 * default): a call that finds the line full throws `Error('Too many GLB files are waiting to be sanitised')` and its
 * file is not looked at. That is the load on this process and says nothing about the file. The limits of the policy are
 * checked in the thread, so they bound the same things as before.
 *
 * A hostile file gives `{ accepted: false, reasons, stats }`, it does not throw: the one error that the file can raise
 * itself, the stack overflow of the validator on a chain of 40 000 nodes (with `maxNodeDepth` and `maxNodes` raised), is
 * refused as `VALIDATOR_FAILED`. Only misuse throws (`TypeError` for input that is not a `Uint8Array`, for an invalid
 * option or for a `timeout` or `maxWaiting` that is not a whole number, `RangeError` for an extension the sanitiser cannot
 * rewrite), and a full line, and an error of the worker thread that is neither of the two limits nor that stack overflow
 * (a bug, not a property of the file). This function does not scan for viruses: call `scanVirus` on the stored file as
 * well.
 *
 * The bytes are copied when the function is called, before the call waits for a turn: what the caller changes in its
 * array afterwards does not reach the work, and the array stays usable. A call that waits holds that copy.
 *
 * The file that comes in is bounded by `maxBytes` and the sanitised one by `maxOutputBytes` (twice `maxBytes` when not
 * given). The writer puts every accessor out once more by itself, also when several share bytes, so a small file can give
 * a sanitised one many times its size; a result over the limit is refused as `LIMIT_EXCEEDED` with
 * `limit: 'maxOutputBytes'`. The check runs after the write, so it bounds what is stored or served and not the memory of
 * the write, which `maxAccessorBytes`, the image limits and the heap limit of the thread bound. A file that is not
 * hostile grows little: geometry alone, also meshopt-compressed, 1.00; a file with 499 900 triangles and sixteen
 * 2048 by 2048 JPEG textures 1.10; one JPEG at quality 30, 50, 75 and 90 written again at 90, 1.79, 1.69, 1.36 and 0.91; a
 * four-colour palette PNG 5.4. A model of palette PNGs, or of lossy textures saved under quality 50, near the input
 * limit can pass it and fail the output limit: raise `maxOutputBytes` for such files.
 *
 * What a file can cost is limited by the thread and by two counts, and not closed by the policy. **The heap limit of the
 * thread is not a guarantee, and on Node 24 it missed shapes that a 4 MiB file can hold.** Before `maxJsonObjects` and
 * `maxScenes` existed, two shapes were run in the thread with the limit at 256 MB (a JSON chunk that is one flat list of
 * 1 390 000 empty texture samplers, and 500 scenes that name one root of 10 000 nodes). Node 22.22.1, 26.13.0 and 26.13.1
 * refused both as `OUT_OF_MEMORY` (about 0.8 to 1.3 s). On Node 24 (24.11.1, 24.12.0, 24.14.0, 24.18.0, 24.21.0 and
 * 24.22.1, one run each) the samplers ended the whole process with V8's fatal out-of-memory error (exit code 134) every
 * time, and so did the 500 scenes on 24.11.1, 24.14.0 and 24.22.1 (24.12.0, 24.18.0 and 24.21.0 refused them). Version 11.0.0
 * of this package accepted both on the main thread (about 2.4 to 2.7 s and 1.7 to 1.9 GiB), so for a host on Node 24 the
 * thread alone was a regression. No value of the limit was a guarantee, and the result did not follow the value in any
 * order. Measured with the two counts raised, five runs for each value (64, 128, 192, 256 and 384 MB): the 1 390 000
 * samplers ended the process in 5, 0, 3, 5 and 5 runs on Node 24.14.0 and in 4, 0, 3, 5 and 5 runs on 24.22.1 (refused as
 * `OUT_OF_MEMORY` in the others), the 500 scenes in 0, 0, 0, 4 and 0 runs on 24.14.0 and in 0, 0, 0, 5 and 0 runs on
 * 24.22.1 (so 256 MB, the value in use, was the one that failed), and Node 26.13.1 refused both in every run at every
 * value. The cause: when the heap of the thread reaches its limit Node's callback runs (`NODE_DEBUG_NATIVE=DIAGNOSTICS`
 * prints it) and ends the thread, and on the V8 of Node 24 (13.6) the thread is not stopped before V8 fails the allocation
 * and ends the process. No version is safe from a single allocation of that kind: a worker with the same limit that parses
 * a text of 6 million `{}` with `JSON.parse` ended the process on Node 22.22.1, 24.14.0, 24.22.1 and 26.13.1 alike.
 *
 * The two counts stop the shapes found before the heap is used. Every shape measured (a flat list of 1 390 000 items
 * in samplers, scenes, skins, cameras, buffer views, buffers, animation channels, animation samplers and primitives,
 * and 50 to 3000 scenes over one root) is refused as `LIMIT_EXCEEDED` in 0.07 to 0.2 s on a quiet host (one run each, Node
 * 24.14.0, 24.22.1 and 26.13.1; 0.2 to 0.9 s at a load average of 80, five runs each of the samplers and of 500 scenes, also
 * on Node 22.22.1), and shapes just inside the counts (99 990 empty samplers, 32 scenes over a root of 10 000 nodes) ran to the
 * end on all three, accepted or refused by the validator, with no abort. That is what was measured, not a proof: a shape
 * that allocates much with fewer items was not looked for. A host on Node 24 that takes uploads from a source it does not
 * trust keeps these two limits and `maxJsonBytes` at their defaults or lower, bounds the memory of the process from
 * outside, and is ready for the process to end. A valid file of the shapes above is refused too, and the heap limit is
 * not an option. A file that is wide and not hostile fits: 10 000 nodes, 1000 meshes, 5000 accessors and 500 materials (1.1 MB) were accepted at 64 MB of heap and refused
 * at 48 MB, and the heaviest file the defaults allow (9.2 MB, 499 900 triangles, sixteen 2048 by 2048 textures) was
 * accepted at 32 MB in about 0.7 s, because the data of accessors and images is not on the heap of JavaScript. The work
 * also grows with products of such counts inside every default limit: scenes that name the same node (the validator
 * walks the subtree below it for every scene), scene roots that have the same child, objects that share the data of a big
 * accessor, and skins over a deep hierarchy. Those were measured on the main thread (see Mind the load in
 * `docs/code/files.md`), not a closed list, and they were not run again in the thread. What the thread changes is where
 * they end: at the heap limit or at `timeout`, a refusal that comes at the limit, so a call of such a file holds a place
 * for up to `timeout`, and a source you do not trust gets a lower `timeout`. A chain of nodes with `maxNodeDepth` and
 * `maxNodes` raised takes time in step with its depth (5000 levels about 3 s, 9000 about 10 s), and one of 40 000 levels
 * overflows the stack of the validator and is refused as `VALIDATOR_FAILED`.
 *
 * @param input the whole GLB file
 * @param options the limits and the extension list, see {@link IGlbPolicy}, and `timeout` and `maxWaiting`, see
 * {@link IGlbCallOptions}. Every field has a safe default.
 */
export async function sanitiseGlb(input: Uint8Array, options: ISanitiseGlbOptions = {}): Promise<IGlbSanitiseResult> {
	const { policy, timeout, maxWaiting } = resolveGlbCall(options)
	if (!(input instanceof Uint8Array)) {
		throw new TypeError('sanitiseGlb: input must be a Uint8Array or a Buffer')
	}
	// One private copy, exactly as long as the file and with nobody else on its buffer: glTF Transform reads from offset 0 of
	// the underlying buffer, so a view or a pooled Buffer would fail to read. It freezes what every stage sees if the caller
	// changes its array while this call waits or runs, and it can move to the thread without a second copy.
	const bytes = new Uint8Array(input)
	return await inGlbTurn(() => runSanitiseGlb(bytes, policy, timeout), maxWaiting)
}
