import type { DbConnectError } from '@lib/PostgreSQL/error/DbConnectError.mjs'
import type { IPoolCounterName } from '@lib/PostgreSQL/pool/IPoolCounterName.mjs'

import type { IReportSettings } from './IReportSettings.mjs'

/**
 * Counts a refused connection under `counterName` and logs it at `warn` as `database connection refused` with the
 * closed `reason` and, when there is one, the short `errorCode`. Never the text of the driver.
 */
export function reportConnectFailure(failure: DbConnectError, counterName: IPoolCounterName, settings: IReportSettings): void {
	settings.count(counterName)
	settings.logger.warn('database connection refused', {
		reason: failure.reason,
		...(failure.code === undefined ? {} : { errorCode: failure.code })
	})
}
