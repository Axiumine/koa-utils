/**
 * Probe CPU cost of hash compare: record every value fed to `node:crypto` hash.
 *
 * Pin = digest count of submitted secret, not time. Timing flaky on shared CI, count exact. `safeEqualSecret` digest
 * both sides per call → N rows = N digests of submitted value. Digest once + reuse → 1. Restore in afterEach via
 * `releaseTimingSafeEqual` (sinon.restore + ESM export sync).
 */
import crypto from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import sinon from 'sinon'

/** Wrap `crypto.createHash`: every `update(data)` push `data` into the returned list, hash itself untouched. */
export function probeDigestInputs(): unknown[] {
	const fed: unknown[] = []
	const real = crypto.createHash.bind(crypto)

	sinon.stub(crypto, 'createHash').callsFake(((...args: Parameters<typeof crypto.createHash>) => {
		const hash = real(...args)
		const update = hash.update.bind(hash) as (data: unknown, ...rest: unknown[]) => unknown
		// instance property shadow the prototype method → real update still run, return value (the hash) kept
		hash.update = ((data: unknown, ...rest: unknown[]) => {
			fed.push(data)
			return update(data, ...rest)
		}) as typeof hash.update
		return hash
	}) as typeof crypto.createHash)
	// named import in safeEqualSecret read live binding → sync needed after stub
	syncBuiltinESMExports()

	return fed
}
