import type { Socket } from 'node:net'

/** The error a socket that is still connecting is destroyed with when the scan that opened it is over. */
const SCAN_OVER = 'The virus scan is over'

const ignore = () => undefined

/**
 * Destroy a socket of a virus scan that is over. A socket that is still connecting is destroyed WITH an error: `clamscan`
 * settles its `_initSocket` call only through the 'error' listener of the socket (a socket destroyed with no error only emits
 * 'close'), and until the call settles, `scanFile` keeps the read stream it opened for the file, and its descriptor, open.
 * A connected socket is destroyed without an error. An 'error' that nothing listens to crashes the process, so a socket that
 * has no listener (a scanner that opens it some other way) gets an empty one first.
 *
 * @param socket a socket the scan opened
 */
export function destroySocket(socket: Socket) {
	if (!socket.connecting) {
		socket.destroy()
		return
	}
	if (socket.listenerCount('error') === 0) {
		socket.once('error', ignore)
	}
	socket.destroy(new Error(SCAN_OVER))
}
