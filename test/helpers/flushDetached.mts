/**
 * Wait detached work (`notify`) run + settle.
 *
 * `notify` queue send in microtask, nobody await → 1 macrotask turn drain all pending microtasks → stubbed mailer
 * called, rejection reached its `.catch`. Fake mailers resolve at once → no real I/O to wait for.
 */
export const flushDetached = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
