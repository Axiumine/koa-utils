// createLimiter: ≤ `size` at once, in order, place freed on failure too.
import { createLimiter } from '@private/lib/createLimiter.mjs'
import { expect } from 'chai'

const tick = async () => {
	await new Promise((resolve) => setImmediate(resolve))
}

// tasks that run until released
const start = (inTurn: ReturnType<typeof createLimiter>, count: number) => {
	const started: number[] = []
	const release: (() => void)[] = []
	const runs = Array.from({ length: count }, (_, at) =>
		inTurn(async () => {
			started.push(at)
			await new Promise<void>((resolve) => {
				release.splice(at, 1, resolve)
			})
			return at
		})
	)
	const end = async (at: number) => {
		release[at]?.()
		await tick()
	}
	return { started, runs, end }
}

describe('createLimiter', () => {
	it('starts at most size tasks, the next one when one ends, in order', async () => {
		const { started, runs, end } = start(createLimiter(2), 4)
		await tick()
		expect(started).to.deep.equal([0, 1])

		await end(1)
		expect(started).to.deep.equal([0, 1, 2])

		await end(0)
		expect(started).to.deep.equal([0, 1, 2, 3])

		await end(2)
		await end(3)
		expect(await Promise.all(runs)).to.deep.equal([0, 1, 2, 3])
	})

	it('has every place free again once nobody waits', async () => {
		const inTurn = createLimiter(2)
		const first = start(inTurn, 3)
		await tick()
		await first.end(0)
		await first.end(1)
		await first.end(2)
		await Promise.all(first.runs)

		const second = start(inTurn, 3)
		await tick()

		expect(second.started).to.deep.equal([0, 1])
	})

	// line full → refused at once, task never run, line untouched
	it('refuses a call that finds maxWaiting already waiting, and takes calls again once the line is shorter', async () => {
		const inTurn = createLimiter(1)
		const { started, runs, end } = start(inTurn, 2)
		await tick()
		let ran = false
		const refused = await Promise.allSettled([
			inTurn(() => {
				ran = true
				return Promise.resolve(0)
			}, 1)
		])

		expect(refused[0]).to.have.nested.property('reason.message', 'Too many calls are waiting for a turn')
		expect(ran).to.equal(false)

		await end(0)
		const accepted = inTurn(() => Promise.resolve('later'), 1)
		await end(1)

		expect(await accepted).to.equal('later')
		expect(started).to.deep.equal([0, 1])
		await Promise.all(runs)
	})

	it('maxWaiting 0 refuses with the given message only when no place is free', async () => {
		const inTurn = createLimiter(1, 'busy')

		const [first, second] = await Promise.allSettled([
			inTurn(() => Promise.resolve('ran'), 0),
			inTurn(() => Promise.resolve('never'), 0)
		])

		expect(first).to.have.property('value', 'ran')
		expect(second).to.have.nested.property('reason.message', 'busy')
	})

	it('has no limit on the line without maxWaiting', async () => {
		const inTurn = createLimiter(1)

		const runs = Array.from({ length: 500 }, (_, at) => inTurn(() => Promise.resolve(at)))

		expect((await Promise.all(runs)).at(-1)).to.equal(499)
	})

	it('frees the place of a task that fails and passes its error on', async () => {
		const inTurn = createLimiter(1)
		const failed = inTurn(() => Promise.reject(new Error('boom')))
		const next = inTurn(() => Promise.resolve('ran'))

		const [first, second] = await Promise.allSettled([failed, next])

		expect(first).to.have.nested.property('reason.message', 'boom')
		expect(second).to.have.property('value', 'ran')
	})
})
