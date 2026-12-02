// safe: the helper's keys are fixed literals, only values are dynamic; a computed key outside a `return` of an object is not this rule's concern
export function buildFilter(ctx: any) {
	return { email: ctx.request.body.email, deleted: false }
}
export const buildOtherFilter = (ctx: any) => {
	return { ...(ctx.request.body.email ? { email: ctx.request.body.email } : {}), deleted: false }
}
export async function ok(ctx: any, User: any) {
	return User.findOne(buildFilter(ctx))
}
