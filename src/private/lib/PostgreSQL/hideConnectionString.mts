/**
 * Makes the `connectionString` setting of a driver pool non-enumerable. pg-pool hides a discrete `password` setting so that
 * a pool that is logged, inspected or serialised does not show it, but `createPool` gives the driver the whole URL, so
 * the password would sit in `pool.options.connectionString` as an enumerable string. The value stays where it is, still
 * readable and writable by name (the driver reads it by name when it builds a client); only the default enumeration, and
 * with it `util.inspect`, `console.log`, `JSON.stringify` and the logger of the caller, no longer reach it.
 *
 * It is a hiding from enumeration and nothing more: `util.inspect(pool, { showHidden: true })`, `util.format('%o', pool)`,
 * `Object.getOwnPropertyNames`, `Reflect.ownKeys` and `Object.getOwnPropertyDescriptors` still reach the value, exactly
 * as they reach the hidden `password` setting of pg-pool. A copy made with `{ ...pool.options }` or `Object.assign` does
 * not carry the setting.
 *
 * It is best effort and never throws, because it runs after the pool exists. A pool with no `options` object, with no
 * own `connectionString`, or whose `connectionString` cannot be redefined (a frozen or sealed `options` object, a
 * non-configurable property) is left as it is, and the setting then stays enumerable. The real pg-pool is never in that
 * case: its `options` is a fresh copy.
 */
export function hideConnectionString(pool: object): void {
	const options: unknown = (pool as { readonly options?: unknown }).options
	if (typeof options !== 'object' || options === null || !Object.hasOwn(options, 'connectionString')) return
	Reflect.defineProperty(options, 'connectionString', { enumerable: false })
}
