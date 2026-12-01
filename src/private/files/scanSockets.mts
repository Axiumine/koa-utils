import { AsyncLocalStorage } from 'node:async_hooks'
import diagnostics from 'node:diagnostics_channel'
import type { Socket } from 'node:net'

import { destroySocket } from '@private/files/destroySocket.mjs'

/** The private method of `clamscan` that opens the connection to the daemon (`_initSocket`, declared `private` in its types). */
const SOCKET_FACTORY = '_initSocket'

/** The channel on which Node announces every client socket (`net.createConnection`, `tls.connect`) as it is created, before it connects. */
const CLIENT_SOCKET_CHANNEL = 'net.client.socket'

const NO_FACTORY_WARNING =
	'The installed `clamscan` has no `_initSocket` method, so a virus scan that gives up at its deadline cannot close its socket: ' +
	'one descriptor stays open per such scan until the daemon closes it. Use a `clamscan` that has it (2.4.0 does), and watch the descriptors of the process.'

/** What one `scanVirus` call opened: the sockets so far, and whether the call is over (a socket that comes later is closed at once). */
interface IScan {
	sockets: Set<Socket>
	over: boolean
}

/** A socket handed over to the scan: remembered, or destroyed at once when the scan is already over. */
const keep = (scan: IScan, socket: Socket) => {
	if (scan.over) {
		destroySocket(socket)
	} else {
		scan.sockets.add(socket)
	}
}

/**
 * A socket Node has just announced. Node is still inside `connect()` here: a socket destroyed now is revived by it (`net`) or
 * crashes the process (`tls`), so one that belongs to a scan that is over is destroyed once Node is done with it.
 */
const take = (scan: IScan, socket: Socket) => {
	if (scan.over) {
		queueMicrotask(() => {
			destroySocket(socket)
		})
	} else {
		scan.sockets.add(socket)
	}
}

/** The end of a scan: every socket it opened is destroyed, and the ones that come later are destroyed as they come. */
const finish = (scan: IScan) => {
	scan.over = true
	for (const socket of scan.sockets) {
		destroySocket(socket)
	}
}

/**
 * The part of the pair that sees a socket at its creation. `run(scan, call)` runs one factory call and, for the synchronous
 * run of that call only, hands every socket Node announces on the `net.client.socket` channel to `scan`. `subscribe()` joins
 * the channel on its first call, never before and never twice, and never leaves it. One tap per `createScanSockets`.
 */
function createSocketTap() {
	let subscribed = false
	// the scan whose factory call is running right now
	let opening: IScan | undefined

	const subscribe = () => {
		if (!subscribed) {
			subscribed = true
			diagnostics.subscribe(CLIENT_SOCKET_CHANNEL, (message) => {
				if (opening) {
					take(opening, (message as { socket: Socket }).socket)
				}
			})
		}
	}

	const run = (scan: IScan | undefined, call: () => Promise<Socket>) => {
		opening = scan
		try {
			return call()
		} finally {
			opening = undefined
		}
	}

	return { subscribe, run }
}

/**
 * Build the pair that makes a virus scan close its own sockets. `clamscan` hands the caller no handle to the connection it
 * opens, and on a deadline it only half-closes it (`end()`, never `destroy()`), so a daemon that accepted the connection
 * and never answers, or that has not accepted it yet, keeps one descriptor open per scan that gave up. The two functions
 * close that gap:
 *
 * - `watch(scanner)` wraps the socket factory of the scanner, once. The call that owns a socket is found through
 *   `AsyncLocalStorage`, so two scans at once never touch each other's sockets, and a call made outside any scan (the `ping`
 *   of the init) goes through as it was. The socket is taken at its creation, not when the factory answers: the factory
 *   answers only once the socket has connected, and a socket that is still connecting at the deadline would be missed. Node
 *   announces each client socket on the `net.client.socket` channel as it is created; only what is announced during the
 *   synchronous run of the factory call is taken, so a socket that anything else opens meanwhile is never touched. The
 *   socket the factory answers with is taken as well, for a scanner that opens it some other way.
 * - `closing(work)` runs one scan and, when it ends (an answer, an error or the deadline), destroys every socket the scan
 *   opened. A socket that comes after that moment is destroyed as soon as it is announced or handed over. One that is still
 *   connecting is destroyed with an error (see `destroySocket.mts`), so that `clamscan` settles its call and closes the read stream
 *   of the file it opened.
 *
 * `_initSocket` is private and `clamscan` is a peer with no floor. Where the scanner has no such method `watch` leaves it as
 * it is and one warning per function built says so. The flag of "already warned" lives in the closure, so a spec builds its own.
 * The channel is subscribed to at the first wrapped scanner, never at import, and never unsubscribed.
 */
export function createScanSockets() {
	const scans = new AsyncLocalStorage<IScan>()
	const tap = createSocketTap()
	let warned = false

	/**
	 * @param scanner the value `NodeClam.init` resolved with
	 */
	const watch = (scanner: unknown): void => {
		const factory: unknown = typeof scanner === 'object' && scanner !== null ? Reflect.get(scanner, SOCKET_FACTORY) : undefined
		if (typeof factory !== 'function') {
			if (!warned) {
				warned = true
				console.warn(NO_FACTORY_WARNING)
			}
			return
		}
		tap.subscribe()
		const open = factory.bind(scanner) as (...args: unknown[]) => Promise<Socket>
		Reflect.set(scanner as object, SOCKET_FACTORY, async (...args: unknown[]) => {
			// read before the first `await`: the store belongs to the call that asked for the socket
			const scan = scans.getStore()
			const socket = await tap.run(scan, () => open(...args))
			if (scan) {
				keep(scan, socket)
			}
			return socket
		})
	}

	/**
	 * @param work one scan, started inside this call so that the sockets it opens are known to it
	 */
	const closing = async <T,>(work: () => Promise<T>): Promise<T> => {
		const scan: IScan = { sockets: new Set(), over: false }
		try {
			return await scans.run(scan, work)
		} finally {
			finish(scan)
		}
	}

	return { watch, closing }
}

/** The pair `scanVirus` uses: one per process, so one warning per process */
export const scanSockets = createScanSockets()
