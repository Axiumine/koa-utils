import { withDeadline } from '@private/lib/withDeadline.mjs'

import { redisCommandTimeout } from './redisClientOptions.mjs'

/**
 * A Redis call (the `exec()` of a `multi()` chain) under the deadline of `REDIS_COMMAND_TIMEOUT`, read at call time. This is
 * the one place where that variable bounds the wait for the reply: the `commandOptions.timeout` of the client bounds only the
 * wait before a command is written (node-redis drops its timer at the write). node-redis 6.3 and earlier put no timeout on a
 * chain at all; from 6.4.0 the client also times a chain, again only until its first command is written, and both fire at
 * about the same time. Without this deadline a chain waits for as long as Redis is unreachable or silent. `0` means no
 * bound: `work` comes back as it is.
 *
 * The deadline cuts the wait, not the command: a chain that times out stays queued in the client and runs when the
 * connection comes back (or is dropped with the queue), and a chain already written may still run on the server. Every chain
 * of this package is safe in that direction. A plain command (a guard read, the plain `del`) is not wrapped and stays
 * unbounded against a server that stops answering after the write.
 *
 * @param work the pending call
 */
export const withRedisDeadline = <T,>(work: Promise<T>): Promise<T> => {
	const milliseconds = redisCommandTimeout()
	return milliseconds === 0 ? work : withDeadline(work, milliseconds, `Redis did not answer in ${milliseconds} ms`)
}
