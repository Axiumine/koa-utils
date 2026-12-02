/**
 * Turns the value of one environment variable of a connection setting into what the driver expects: an unset or empty
 * variable is `undefined`, never the string `'undefined'` that an interpolated template literal would give.
 *
 * The call site passes `process.env['NAME']` itself, so the variable is still read at call time and stays a literal
 * key. The distinction matters to the drivers: `pg` and `Sequelize` fall back to their own defaults (the `PG*`
 * variables, `localhost`, no password) only when the setting is falsy, and the truthy string `'undefined'` switches
 * that fallback off.
 */
export const envString = (value: string | undefined): string | undefined => value || undefined
