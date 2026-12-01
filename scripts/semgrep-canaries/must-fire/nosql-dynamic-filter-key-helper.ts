// expect: koa-utils.nosql-injection.dynamic-filter-key-helper
// Filter built in a helper and returned: the call site is a plain `findOne(buildFilter(ctx))`, which
// `dynamic-filter-key` cannot see. The helper's own `return` is where the computed key shows.
export function buildFilter(ctx: any) {
	return { _id: 1, [ctx.request.body.field]: ctx.request.body.value }
}
export async function bad(ctx: any, User: any) {
	return User.findOne(buildFilter(ctx))
}
