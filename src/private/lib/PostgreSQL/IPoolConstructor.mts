import type { IPoolShape } from './IPoolShape.mjs'

/** The driver's `Pool` class as the checked subclass needs it: it is read for `newClient` before it is extended. */
export interface IPoolConstructor {
	new (config: Record<string, unknown>): IPoolShape
	readonly prototype: Partial<IPoolShape>
}
