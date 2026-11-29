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

	it('frees the place of a task that fails and passes its error on', async () => {
		const inTurn = createLimiter(1)
		const failed = inTurn(() => Promise.reject(new Error('boom')))
		const next = inTurn(() => Promise.resolve('ran'))

		const [first, second] = await Promise.allSettled([failed, next])

		expect(first).to.have.nested.property('reason.message', 'boom')
		expect(second).to.have.property('value', 'ran')
	})
})
