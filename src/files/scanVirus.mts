import { errorMessage } from '@private/dataSources/errorMessage.mjs'
import { scanSockets } from '@private/files/scanSockets.mjs'
import { assertKnownKeys } from '@private/lib/assertKnownKeys.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { withDeadline } from '@private/lib/withDeadline.mjs'
import NodeClam from 'clamscan'

import { VirusScanError } from './VirusScanError.mjs'

const DEFAULT_TIMEOUT = 60_000

let clamScanInstance: NodeClam | null = null
// how long one call to ClamAV may take: `clamdscan.timeout` of the options the instance was created with
let clamTimeout = DEFAULT_TIMEOUT

type TClamdscanOptions = NonNullable<NodeClam.Options['clamdscan']>

// A new object on every call: NodeClam deletes the nested keys from the options it is given.
function mergeClamOptions(options: Partial<NodeClam.Options> = {}) {
	const { clamdscan: overrides, ...rest } = options
	const clamdscan: TClamdscanOptions = {
		socket: '/var/run/clamav/clamd.ctl',
		timeout: DEFAULT_TIMEOUT,
		multiscan: true,
		localFallback: false,
		...overrides
	}
	// NodeClam prefers the socket to host and port: a caller that names a TCP daemon must not keep the default socket
	if ((overrides?.host || overrides?.port) && overrides.socket === undefined) {
		clamdscan.socket = false
	}
	return { removeInfected: true, quarantineInfected: false, debugMode: false, ...rest, clamdscan }
}

// NodeClam can stay pending for ever when the daemon stops answering or closes without a reply: the deadline is ours
const inTime = <T,>(work: Promise<T>, timeout: number) => withDeadline(work, timeout, `ClamAV did not answer in ${timeout} ms`)

/**********
 * Call inside koa initialization
 *
 * `options` override the defaults key by key, `clamdscan` included. With `clamdscan.host` or `clamdscan.port` and no
 * `clamdscan.socket`, the default unix socket is dropped.
 *
 * `clamdscan.timeout` (60 000 ms by default) is also the longest this call and every later scan wait for ClamAV.
 */
export async function initClamScan(options?: Partial<NodeClam.Options>) {
	console.info('[ClamScan] init...')

	try {
		const clamOptions = mergeClamOptions(options)
		// read before `init`, which deletes keys from the object it is given
		const timeout = clamOptions.clamdscan.timeout || DEFAULT_TIMEOUT
		const scanner = await inTime(new NodeClam().init(clamOptions), timeout)
		scanSockets.watch(scanner)
		clamScanInstance = scanner
		clamTimeout = timeout
		console.info('[ClamScan] OK: ClamScan has been initialized successfully')
		return clamScanInstance
	} catch (e) {
		console.error('[ClamScan] Error', errorMessage(e))
		Sentry.captureException(e)
		throw e
	}
}

/**
 * Result of a virus scan.
 *
 * Returned rather than kept internal because the Sentry alert used to be the ONLY
 * effect of detecting an infected file: inverting `if (isInfected)` had no observable
 * consequence, so no test could pin it (@sentry/node is a sealed ES module namespace
 * and is never initialised in the suite, making captureMessage a silent no-op there).
 * `alerted` is set inside the branch precisely so the branch itself is observable.
 *
 * Without `failClosed`, scanVirus does not throw on detection or on a failed scan —
 * blocking is then the caller's decision. Note `scanned: false` means the scan did
 * not complete: treat it as unknown, not as clean.
 */
export interface IScanVirusResult {
	/** true when ClamAV reported the file as infected */
	isInfected: boolean
	/** virus names reported by ClamAV; empty when clean or when the scan failed */
	viruses: string[]
	/** true when the infected-file alert was raised */
	alerted: boolean
	/** false when the scan errored or gave no verdict — the result is unknown, NOT clean */
	scanned: boolean
}

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ failClosed: maybeValue }` */
export interface IScanVirusOptions {
	/** throw a `VirusScanError` for an infected file and for a scan that did not complete */
	failClosed?: boolean | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

// NodeClam resolves with `isInfected: null` after a timeout or an unreadable reply: that is not a verdict
async function readVerdict(scanner: NodeClam, filePath: string) {
	const { isInfected, viruses } = await scanSockets.closing(() => inTime(scanner.scanFile(filePath), clamTimeout))
	if (typeof isInfected !== 'boolean') {
		throw new Error('ClamAV returned no verdict')
	}
	return { isInfected, viruses }
}

function alertInfected(filePath: string, viruses: string[]) {
	Sentry.withScope((scope) => {
		scope.setTag('file', filePath)
		scope.setContext('viruses', { list: viruses, count: viruses.length })
		scope.setLevel('warning')
		Sentry.captureMessage(`Infected file detected: ${filePath}`)
	})
}

// A scanner that was never initialised, or whose initialisation failed, is a scan that cannot complete
function requireScanner({ failClosed }: IScanVirusOptions): NodeClam {
	if (clamScanInstance) return clamScanInstance
	const error = new Error('ClamScan has not been initialized. Call initClamScan first.')
	throw failClosed ? new VirusScanError('SCAN_FAILED', [], { cause: error }) : error
}

/**
 * Scan a file with ClamAV. The file is left where it is: removing a refused file is the caller's job.
 *
 * A daemon that gives no answer within `clamdscan.timeout` (see `initClamScan`) is a scan that did not complete.
 *
 * @param filePath
 * @param options `failClosed: true` rejects with a `VirusScanError` unless ClamAV said the file is clean
 */
export async function scanVirus(filePath: string, options: IScanVirusOptions = {}): Promise<IScanVirusResult> {
	assertKnownKeys(options, ['failClosed'], 'options')
	const scanner = requireScanner(options)

	let result: IScanVirusResult
	try {
		const { isInfected, viruses } = await readVerdict(scanner, filePath)

		let alerted = false
		if (isInfected) {
			alerted = true
			alertInfected(filePath, viruses)
		}

		result = { isInfected, viruses, alerted, scanned: true }
	} catch (e) {
		Sentry.captureException(e, {
			extra: { detail: `Error while scanning the file ${filePath}` }
		})
		if (options.failClosed) {
			throw new VirusScanError('SCAN_FAILED', [], { cause: e })
		}
		return { isInfected: false, viruses: [], alerted: false, scanned: false }
	}

	if (options.failClosed && result.isInfected) {
		throw new VirusScanError('VIRUS_FOUND', result.viruses)
	}
	return result
}
