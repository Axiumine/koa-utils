import { createLimiter } from '@private/lib/createLimiter.mjs'
import { runInWorker, WorkerLimitError } from '@private/pdf/runInWorker.mjs'
import { availableParallelism } from 'os'

import type { IGlbPolicy } from '../../files/GLB_POLICY_DEFAULTS.mjs'
import type { IGlbReason, IGlbSanitiseResult } from '../../files/IGlbSanitiseResult.mjs'
import { emptyStats, rejected } from './glbStats.mjs'
import type { IGlbWorkerData } from './postSanitised.mjs'

// A thread of the sanitiser takes some tens of megabytes before it holds a file, and the validator and the reader take
// hundreds for a large one: further calls wait for their turn. One line for both public functions: a function that took a
// place and called the other would wait for itself when the four places are held. Its own gate, not the one of the images
// or of the PDF files: the work and the memory are of another kind
export const inGlbTurn = createLimiter(Math.min(4, availableParallelism()), 'Too many GLB files are waiting to be sanitised')

// The heap of JavaScript of one thread, where the validator and glTF Transform keep every object of the file. The memory of
// the accessor data and of the images is not part of it: that is bounded by the limits of the policy
const THREAD_LIMITS = { maxOldGenerationSizeMb: 256 }

/** The reason for a thread that was ended for a limit: a property of the file and of the limits, so an answer, not a throw. */
function reasonOf(error: WorkerLimitError, timeout: number): IGlbReason {
	return error.limit === 'memory'
		? { code: 'OUT_OF_MEMORY', message: 'the file needs more memory than the worker thread may take' }
		: { code: 'TIMEOUT', message: `the work on the file took longer than the timeout of ${timeout} ms` }
}

/**
 * True for the error the Khronos validator raises when it runs out of stack: a hierarchy of tens of thousands of levels,
 * which only a caller that raised `maxNodes` and `maxNodeDepth` far past their defaults lets in. The validator throws it
 * outside every `try`, so it reaches the caller of the thread as an error of the thread. It is `Error('Stack Overflow')`,
 * made by the Dart runtime of the validator, which puts the original `RangeError` in the property `dartException`: both
 * are matched, so no other error of the thread is taken for it.
 */
export function isStackOverflow(error: unknown): boolean {
	return error instanceof Error && error.message === 'Stack Overflow' && 'dartException' in error
}

/**
 * Sanitise one file in a worker thread of its own. The thread is ended when it answers, when it needs more of the heap than
 * it may take and when it takes longer than `timeout`; the last two give a rejected result, and so does a validator that
 * ran out of stack on the file (`VALIDATOR_FAILED`). The caller holds a place of `inGlbTurn` while it waits for this.
 *
 * @param bytes the private copy of the file, see `sanitiseGlbPipeline`: the thread gets a copy of it
 * @param policy the resolved policy
 * @param timeout milliseconds the thread may take
 * @throws the error of the thread when it is none of those, and `Error` when it ends without a result
 */
export async function runSanitiseGlb(bytes: Uint8Array, policy: IGlbPolicy, timeout: number): Promise<IGlbSanitiseResult> {
	const script = new URL('./sanitiseGlbWorker.mjs', import.meta.url)
	const data: IGlbWorkerData = { bytes, policy }
	try {
		return (await runInWorker(script, data, timeout, THREAD_LIMITS)) as IGlbSanitiseResult
	} catch (error) {
		if (error instanceof WorkerLimitError) {
			return rejected([reasonOf(error, timeout)], emptyStats(bytes.length))
		}
		if (isStackOverflow(error)) {
			return rejected(
				[{ code: 'VALIDATOR_FAILED', message: 'the glTF Validator ran out of stack on the file' }],
				emptyStats(bytes.length)
			)
		}
		throw error
	}
}
