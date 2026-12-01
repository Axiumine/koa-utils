import { errorMessage } from './errorMessage.mjs'

/**
 * The shutdown methods of the `redis` clients the peer range `<7` allows, under every name they ever had. node-redis 5 and
 * 6 have `close` and `destroy`; 4.x has neither, only `quit` (graceful, like `close`) and `disconnect` (forced, like
 * `destroy`). A client of one major has the old names too (5.x, 6.x keep `quit` and `disconnect` as deprecated aliases),
 * but never counts on them.
 */
export interface IRedisShutdown {
	close?: () => Promise<unknown>
	quit: () => Promise<unknown>
	destroy?: () => unknown
	disconnect: () => Promise<unknown>
}

/**
 * Closes the client gracefully: pending commands finish first. `close` on node-redis 5 and 6, `quit` on 4.x.
 *
 * @param client the `redisClient` singleton
 */
export const closeRedisClient = (client: IRedisShutdown): Promise<unknown> =>
	typeof client.close === 'function' ? client.close() : client.quit()

/**
 * Drops the connection at once and rejects every pending command: `destroy` on node-redis 5 and 6, `disconnect` on 4.x.
 * A `quit` would queue behind a `connect()` that never ends, which is what this is for. It never throws: a client that is
 * already closed refuses to be destroyed, and the caller has a report to make that this must not hide. The cause is
 * logged, never the client.
 *
 * @param client the `redisClient` singleton
 */
export const destroyRedisClient = async (client: IRedisShutdown): Promise<void> => {
	try {
		await (typeof client.destroy === 'function' ? client.destroy() : client.disconnect())
	} catch (e) {
		console.error('[Redis] Error while dropping the connection', errorMessage(e))
	}
}
