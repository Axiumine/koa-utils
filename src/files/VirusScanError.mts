export type TVirusScanErrorCode = 'VIRUS_FOUND' | 'SCAN_FAILED'

/**
 * A file refused by the virus check: ClamAV reported it as infected (`VIRUS_FOUND`), or the scan gave no verdict
 * (`SCAN_FAILED`). Thrown by `scanVirus` with `failClosed: true` and by `uploadTempImage`.
 *
 * The message is fixed and names neither the file path nor the signature. The detail is in `code`, `viruses` and,
 * for a failed scan, `cause`.
 */
export class VirusScanError extends Error {
	readonly code: TVirusScanErrorCode
	/** virus names reported by ClamAV; empty for `SCAN_FAILED` */
	readonly viruses: string[]

	constructor(code: TVirusScanErrorCode, viruses: string[] = [], options?: ErrorOptions) {
		super(code === 'VIRUS_FOUND' ? 'Infected file refused' : 'Virus scan did not complete', options)
		this.name = 'VirusScanError'
		this.code = code
		this.viruses = viruses
	}
}
