// sendArguments: arguments after the command of client.send. No options → NO 2nd argument, not an explicit undefined.
import { sendArguments } from '@private/s3/sendArguments.mjs'
import { expect } from 'chai'

describe('private/s3/sendArguments', () => {
	it('is an empty list for no options', () => {
		expect(sendArguments(undefined)).to.deep.equal([])
		expect(sendArguments(undefined)).to.have.lengthOf(0)
	})

	it('is the options alone, the very object, when there are some', () => {
		const options = { abortSignal: new AbortController().signal }

		const args = sendArguments(options)

		expect(args).to.have.lengthOf(1)
		expect(args[0]).to.equal(options)
	})

	it('spread after a command gives send one argument or two', () => {
		const lengths: number[] = []
		const send = (...received: unknown[]) => lengths.push(received.length)

		send('command', ...sendArguments(undefined))
		send('command', ...sendArguments({ abortSignal: new AbortController().signal }))

		expect(lengths).to.deep.equal([1, 2])
	})
})
