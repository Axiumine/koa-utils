import { expect } from 'chai'

import { VirusScanError } from '../../dist/files/VirusScanError.mjs'

describe('VirusScanError', () => {
	it('VIRUS_FOUND: fixed message, name, code and virus names', () => {
		const err = new VirusScanError('VIRUS_FOUND', ['Trojan.test'])

		expect(err).to.be.instanceOf(Error)
		expect(err.name).to.equal('VirusScanError')
		expect(err.message).to.equal('Infected file refused')
		expect(err.code).to.equal('VIRUS_FOUND')
		expect(err.viruses).to.deep.equal(['Trojan.test'])
		expect(err.cause).to.equal(undefined)
	})

	it('SCAN_FAILED: fixed message, empty virus list by default, cause kept', () => {
		const cause = new Error('ECONNREFUSED')

		const err = new VirusScanError('SCAN_FAILED', undefined, { cause })

		expect(err.message).to.equal('Virus scan did not complete')
		expect(err.code).to.equal('SCAN_FAILED')
		expect(err.viruses).to.deep.equal([])
		expect(err.cause).to.equal(cause)
	})
})
