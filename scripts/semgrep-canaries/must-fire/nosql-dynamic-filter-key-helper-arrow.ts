// expect: koa-utils.nosql-injection.dynamic-filter-key-helper
// Arrow form of the same hazard: the function-declaration pattern alone misses it.
export const buildFilter = (ctx: any) => {
	return { _id: 1, [ctx.request.body.field]: ctx.request.body.value }
}
export async function bad(ctx: any, User: any) {
	return User.findOne(buildFilter(ctx))
}
