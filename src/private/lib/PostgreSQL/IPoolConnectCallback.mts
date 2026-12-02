/** The callback form of the driver pool's `connect`, which `pool.query` uses: the error, the client and the function that gives it back. */
export type IPoolConnectCallback = (error?: Error | null, client?: unknown, done?: (release?: unknown) => void) => void
