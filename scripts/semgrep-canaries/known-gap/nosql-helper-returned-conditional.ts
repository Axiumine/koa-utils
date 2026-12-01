// VULNERABLE, currently silent. The helper returns a conditional, so `dynamic-filter-key-helper` (a computed key at the top level of a returned object literal, or inside a spread of a ternary in it) does not match: the computed key sits inside an arm of the returned ternary.
// Promote to must-fire/ with `// expect: koa-utils.nosql-injection.dynamic-filter-key-helper` if the rule learns this shape.
export const buildFilter = (ctx: any) => {
	return ctx.request.body.strict
		? { _id: 1, [ctx.request.body.field]: ctx.request.body.value }
		: { _id: 1 }
}
export async function bad(ctx: any, User: any) {
	return User.findOne(buildFilter(ctx))
}
