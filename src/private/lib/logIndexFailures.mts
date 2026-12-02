/** The only part of a Mongoose model this module uses: the event emitter. Lets a spec hand over a plain `EventEmitter`. */
interface IIndexEvents {
	on(event: 'index-single-done', listener: (err: unknown, fields: unknown, options: unknown) => void): unknown
}

/** `index-single-done` carries the error of one index: a MongoDB error has a numeric `code` and a `codeName` such as `DuplicateKey`. */
function readCode(err: unknown): { code: number | undefined; codeName: string | undefined } {
	const { code, codeName } = err as { code?: unknown; codeName?: unknown }
	return {
		code: typeof code === 'number' ? code : undefined,
		codeName: typeof codeName === 'string' ? codeName : undefined
	}
}

/**
 * What the server's refusal means for the person reading the log. Fixed text per code: the error message of the server is
 * never logged, because it names the duplicate value (a login address).
 *
 * - 11000 `DuplicateKey`: the unique index cannot be built, because two rows hold one value.
 * - 85 `IndexOptionsConflict`: an index with the same key and the same options exists under another name.
 * - 86 `IndexKeySpecsConflict`: an index with the same name exists with another key or other options (a plain index on
 *   `account.email.newEmailTmp` has the default name of the sparse one, so it is this code).
 *
 * Both are measured against a real `mongod` in `userIndexes.mongod.spec.mts`.
 */
function explain(code: number | undefined): string {
	if (code === 11000) {
		return 'rows already hold the same value for this key: remove the duplicates, then restart'
	}
	if (code === 85) {
		return 'an index with this key and these options already exists under another name: drop it, then restart'
	}
	if (code === 86) {
		return 'an index with this name already exists with another key or other options: drop it, then restart'
	}
	return 'the server refused the build'
}

/**
 * Build the one `console.error` line for an index that was not built. No error text and no value in it, only the model, the key
 * and the options the schema declared, and the code the server answered with.
 */
function describeIndexFailure(label: string, err: unknown, fields: unknown, options: unknown): string {
	const { code, codeName } = readCode(err)
	const answer = code === undefined ? 'no error code' : `${codeName ?? 'error'} ${code}`
	return (
		`[koa-utils] ${label}: the index ${JSON.stringify(fields)} ${JSON.stringify(options)} was not built (${answer}): ${explain(code)}. ` +
		'The application keeps running without this index until the cause is removed and it restarts.'
	)
}

/**
 * Report every index of `model` that the server refuses to build, through `console.error`, one line per index.
 *
 * Mongoose swallows an index build failure at start: `mongoose.model()` ends with `init().catch(noop)`, so the application keeps
 * running with no trace but the model's `'index'` event, which carries only the first error of the whole build. This listens to
 * `'index-single-done'`, which Mongoose emits once per index, with its own error, so that a second failure is not hidden behind
 * the first. A built index (error `null`) is not reported.
 *
 * `console.error` and not Sentry on purpose: importing the Sentry facade here would add `@sentry/node` to every subpath that
 * imports a user model (`peerReach.spec.mts` refuses that). Call it right after `model(...)`, in the same tick, so that the
 * listener is in place before the build starts.
 */
export function logIndexFailures(model: IIndexEvents, label: string): void {
	model.on('index-single-done', (err, fields, options) => {
		if (err) {
			console.error(describeIndexFailure(label, err, fields, options))
		}
	})
}
