import type { IDriverTypes } from '@lib/PostgreSQL/parse/IDriverTypes.mjs'
import type { IPoolEvents } from '@lib/PostgreSQL/pool/IPoolEvents.mjs'

/**
 * The driver module, `import pg from 'pg'`: the node-postgres module is a parameter of `createPool`, never an import.
 * The members are typed loosely on purpose: the factory calls them through narrow shapes of its own, and a test against
 * the real module is the check that the shapes are right.
 *
 * `Client` must be an `EventEmitter` like the one of node-postgres (it needs `on` and `removeListener`): `createPool`
 * listens to the `error` event of a client while it connects, and pg-pool itself calls both on every client. A client
 * that lacks either of them is not supported under node-postgres's `Pool`: with no `on`, pg-pool throws
 * `client.on is not a function` in its connect callback (an unhandled rejection, and the checkout does not settle). The
 * `TypeError` of `createPool`, raised before a timer or a connect is started, is the rejection of the checkout only when
 * the pool does not call the missing method itself, such as a client with `on` but no `removeListener`.
 */
export interface IDbDriver<TPool extends IPoolEvents = IPoolEvents> {
	readonly Client: new (config: never) => unknown
	readonly Pool: new (config: never) => TPool
	readonly types: IDriverTypes
}
