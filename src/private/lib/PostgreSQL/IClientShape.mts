import type { IConnectCallback } from './IConnectCallback.mjs'

/** The members of the driver's client that the checked subclass uses. */
export interface IClientShape {
	/** The wire of the client, as far as a failed connect needs it: the socket to tear down. The driver's client always has both. */
	readonly connection?: { readonly stream?: { destroy(): unknown } }
	connect(): Promise<unknown>
	connect(callback: IConnectCallback): void
	query(text: string): Promise<{ rows: Record<string, unknown>[] }>
	end(): Promise<void>
	on(event: 'error', listener: (error: Error) => void): unknown
	removeListener(event: 'error', listener: (error: Error) => void): unknown
}
