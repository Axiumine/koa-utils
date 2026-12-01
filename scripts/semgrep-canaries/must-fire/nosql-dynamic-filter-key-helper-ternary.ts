// expect: koa-utils.nosql-injection.dynamic-filter-key-helper
// Computed key added conditionally through a spread of a ternary: the plain `return { [k]: v }` pattern misses it.
export function buildFilter(ctx: any) {
	return { _id: 1, ...(ctx.request.body.field ? { [ctx.request.body.field]: ctx.request.body.value } : {}) }
}
export async function bad(ctx: any, User: any) {
	return User.findOne(buildFilter(ctx))
}
