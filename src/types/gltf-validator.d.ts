// gltf-validator ships no types. Only what src/private/glb/validateKhronos.mts reads is declared.
declare module 'gltf-validator' {
	interface IValidatorMessage {
		code: string
		message: string
		/** 0 error, 1 warning, 2 info, 3 hint */
		severity: number
		pointer?: string
	}

	interface IValidatorReport {
		issues: {
			numErrors: number
			messages: IValidatorMessage[]
			/** `true` when the validator stopped at `maxIssues`: later issues, errors included, were never collected. */
			truncated: boolean
		}
	}

	interface IValidatorOptions {
		maxIssues?: number
		/** Issue codes the validator leaves out of the report; an ignored message does not count against `maxIssues`. */
		ignoredIssues?: readonly string[]
	}

	const validator: {
		validateBytes(data: Uint8Array, options?: IValidatorOptions): Promise<IValidatorReport>
	}

	export default validator
}
