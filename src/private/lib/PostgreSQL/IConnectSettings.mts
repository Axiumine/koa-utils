import type { IReportSettings } from './IReportSettings.mjs'

/** What the connect of one client needs besides the client. */
export interface IConnectSettings extends IReportSettings {
	readonly connectTimeoutMs: number
}
