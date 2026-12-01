import type { IGlbPolicy } from '../../files/GLB_POLICY_DEFAULTS.mjs'
import { sanitiseGlbPipeline } from './sanitiseGlbPipeline.mjs'

/** What `sanitiseGlb` hands to the worker thread: the private copy of the file and the resolved policy. */
export interface IGlbWorkerData {
	bytes: Uint8Array
	policy: IGlbPolicy
}

/** The part of the port of a worker thread that is used here. */
export interface IGlbPort {
	postMessage(value: unknown, transferList: ArrayBuffer[]): void
}

/**
 * The work of the worker thread: run the pipeline on the data it was given and post the result to its parent. The bytes
 * of an accepted file move to the parent instead of being copied, so a result of tens of megabytes is not held twice.
 * The logic is here and not in the entry of the thread, because a test run measures this thread and not that one.
 *
 * @param port where the result goes
 * @param data the file and the policy
 */
export async function postSanitised(port: IGlbPort, data: IGlbWorkerData): Promise<void> {
	const result = await sanitiseGlbPipeline(data.bytes, data.policy)
	port.postMessage(result, result.accepted ? [result.glb.buffer as ArrayBuffer] : [])
}
