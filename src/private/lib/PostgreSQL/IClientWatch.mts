/** A temporary watch on the `error` event of one client: see `watchClientErrors`. */
export interface IClientWatch {
	/** Rejects with the first error the client emits while the watch is on. Never resolves. */
	readonly dropped: Promise<never>
	/** Takes the listener off the client. */
	stop(): void
}
