import type { IPoolCounter } from '@lib/PostgreSQL/pool/IPoolCounter.mjs'
import type { IPoolLogger } from '@lib/PostgreSQL/pool/IPoolLogger.mjs'

/** Where a connect failure is counted and logged. */
export interface IReportSettings {
	readonly logger: IPoolLogger
	readonly count: IPoolCounter
}
