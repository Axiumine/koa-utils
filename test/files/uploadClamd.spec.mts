// Real NodeClam + fake clamd on a socket → no stub between uploadTempImage and the wire.
import { expect } from 'chai'
import fs, { createReadStream, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import sinon from 'sinon'

import { initClamScan, scanVirus } from '../../dist/files/scanVirus.mjs'
import { uploadTempImage } from '../../dist/files/uploadTempImage.mjs'
import { VirusScanError } from '../../dist/files/VirusScanError.mjs'
import { IBlockedListener, startBlockedListener } from '../helpers/blockedListener.mjs'
import { IFakeClamd, startFakeClamd } from '../helpers/fakeClamd.mjs'

// EICAR split in 2 → this source file itself not flagged by a scanner
const EICAR = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR', '-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('')
const FOUND = 'Eicar-Test-Signature FOUND'

describe('virus scan against a clamd socket', () => {
	let dir: string
	let tempDir: string
	let source: string
	let clamd: IFakeClamd | undefined
	let blocked: IBlockedListener | undefined

	const upload = () =>
		Promise.resolve({
			createReadStream: () => createReadStream(source),
			filename: 'logo.jpg',
			mimetype: 'image/jpeg',
			encoding: '7bit'
		})

	const connect = async (reply: string, transport: 'unix' | 'tcp' = 'unix', removeInfected = true, timeout?: number) => {
		clamd = await startFakeClamd(reply, transport)
		await initClamScan({ removeInfected, clamdscan: { ...clamd.clamdscan, ...(timeout ? { timeout } : {}) } })
		return clamd
	}

	const refusal = async (run: () => Promise<unknown>) => {
		try {
			await run()
		} catch (e) {
			return e
		}
		return expect.fail('expected a rejection')
	}

	beforeEach(async () => {
		sinon.stub(console, 'info')
		sinon.stub(console, 'error')
		dir = mkdtempSync(path.join(os.tmpdir(), 'upload-clamd-'))
		tempDir = mkdtempSync(path.join(dir, 'tmp-'))
		source = path.join(dir, 'source.jpg')
		await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } } })
			.jpeg()
			.toFile(source)
	})

	afterEach(async () => {
		sinon.restore()
		await clamd?.stop()
		clamd = undefined
		await blocked?.stop()
		blocked = undefined
		rmSync(dir, { recursive: true, force: true })
	})

	for (const transport of ['unix', 'tcp'] as const) {
		it(`${transport}: a clean verdict lets the upload through`, async () => {
			const daemon = await connect('OK', transport)

			const result = await uploadTempImage(upload(), { tempDir })

			expect(daemon.commands).to.include(transport === 'unix' ? 'MULTISCAN' : 'INSTREAM')
			expect(readdirSync(tempDir)).to.deep.equal([path.basename(result.tempFile)])
		})

		it(`${transport}: an infected verdict refuses the upload with removeInfected false and leaves nothing`, async () => {
			await connect(FOUND, transport, false)

			const err = await refusal(() => uploadTempImage(upload(), { tempDir }))

			expect(err).to.be.instanceOf(VirusScanError)
			expect((err as VirusScanError).code).to.equal('VIRUS_FOUND')
			expect(readdirSync(tempDir)).to.deep.equal([])
		})

		it(`${transport}: with clamd stopped after the init the upload is refused and leaves nothing`, async () => {
			const daemon = await connect('OK', transport)
			await daemon.stop()

			const err = await refusal(() => uploadTempImage(upload(), { tempDir }))

			expect(err).to.be.instanceOf(VirusScanError)
			expect((err as VirusScanError).code).to.equal('SCAN_FAILED')
			expect(readdirSync(tempDir)).to.deep.equal([])
		})

		// daemon stops answering, or hangs up w/o reply → deadline = clamdscan.timeout → refused, file gone
		for (const reply of ['SILENT', 'HANG_UP']) {
			it(`${transport}: a daemon that is ${reply} on the scan refuses the upload in time and leaves nothing`, async () => {
				await connect(reply, transport, true, 300)
				const started = Date.now()

				const err = await refusal(() => uploadTempImage(upload(), { tempDir }))

				expect((err as VirusScanError).code).to.equal('SCAN_FAILED')
				expect(Date.now() - started).to.be.lessThan(1800)
				expect(readdirSync(tempDir)).to.deep.equal([])
			})
		}

		it(`${transport}: a daemon frozen at the init rejects initClamScan in time`, async () => {
			clamd = await startFakeClamd('FROZEN', transport)
			const started = Date.now()

			const err = await refusal(() => initClamScan({ clamdscan: { ...clamd?.clamdscan, timeout: 300 } }))

			expect((err as Error).message).to.equal('ClamAV did not answer in 300 ms')
			expect(Date.now() - started).to.be.lessThan(1800)
		})

		for (const reply of ['COMMAND READ TIMED OUT', 'lstat() failed ERROR']) {
			it(`${transport}: the reply "${reply}" is not a verdict → refused`, async () => {
				await connect(reply, transport)

				const err = await refusal(() => uploadTempImage(upload(), { tempDir }))

				expect((err as VirusScanError).code).to.equal('SCAN_FAILED')
				expect(readdirSync(tempDir)).to.deep.equal([])
			})
		}
	}

	// Sockets of ONE scan: spy on `net.createConnection`, fn `clamscan` calls. Sockets of init (the ping) made before → not counted
	describe('the socket of a scan', () => {
		const scanSockets = async (transport: 'unix' | 'tcp', reply: string) => {
			await connect(reply, transport, true, 300)
			const created = sinon.spy(net, 'createConnection')
			const result = await scanVirus(source)
			// spy returned too: spec that scan twice read sockets after the 2nd scan
			return { result, created, sockets: created.returnValues as net.Socket[] }
		}

		for (const transport of ['unix', 'tcp'] as const) {
			// regression guard: before, `clamscan` only half-closed it (`end()`) → 1 descriptor per scan until daemon closed.
			// Measured w/o the wrap: SILENT rows + unix OK row go red. HANG_UP rows + tcp OK row stay green: daemon close its side → Node destroy the client socket itself. → only SILENT carry SECURITY
			it(`SECURITY: ${transport}: a scan given up at the deadline (SILENT daemon) destroys the socket it opened`, async () => {
				const { result, sockets } = await scanSockets(transport, 'SILENT')

				expect(result.scanned, 'no verdict').to.equal(false)
				expect(sockets).to.have.length(1)
				expect(sockets[0]?.destroyed).to.equal(true)
			})

			it(`${transport}: a scan whose daemon hangs up without a reply ends with its socket destroyed`, async () => {
				const { result, sockets } = await scanSockets(transport, 'HANG_UP')

				expect(result.scanned, 'no verdict').to.equal(false)
				expect(sockets).to.have.length(1)
				expect(sockets[0]?.destroyed).to.equal(true)
			})

			it(`${transport}: a scan that got its answer ends with its socket destroyed, and the verdict is the one of the daemon`, async () => {
				const { result, sockets } = await scanSockets(transport, 'OK')

				expect(result).to.deep.equal({ isInfected: false, viruses: [], alerted: false, scanned: true })
				expect(sockets).to.have.length(1)
				expect(sockets[0]?.destroyed).to.equal(true)
			})

			it(`${transport}: every scan opens a socket of its own and destroys it`, async () => {
				const { created } = await scanSockets(transport, 'SILENT')
				await scanVirus(source)

				const sockets = created.returnValues as net.Socket[]
				expect(sockets).to.have.length(2)
				expect(sockets.map((socket) => socket.destroyed)).to.deep.equal([true, true])
			})
		}

		// daemon that never accept() → connect never done at deadline. `clamscan` own socket timeout (same value) only `end()` it → before: stay open
		it('SECURITY: tcp: a socket still connecting at the deadline (accept queue full) is destroyed, not only half-closed', async () => {
			clamd = await startFakeClamd('OK', 'tcp')
			const { port } = clamd.clamdscan as { port: number }
			await initClamScan({ removeInfected: true, clamdscan: { ...clamd.clamdscan, timeout: 1000 } })
			// same port, now a listener that never accepts
			await clamd.stop()
			blocked = await startBlockedListener(port)
			expect(
				blocked.fillers.filter((filler) => filler.connecting),
				'queue is full: the last fillers never connect'
			).to.not.have.length(0)
			const created = sinon.spy(net, 'createConnection')
			// tcp mode: `clamscan` open a read stream of the file BEFORE it has a socket, close it only when `_initSocket` reject / scan settle
			const reading = sinon.spy(fs, 'createReadStream')

			const result = await scanVirus(source)
			// late reject of `clamscan` run after the deadline → let it run
			await new Promise((resolve) => setTimeout(resolve, 100))

			const sockets = created.returnValues as net.Socket[]
			expect(result.scanned, 'no verdict').to.equal(false)
			expect(sockets).to.have.length(1)
			expect(sockets[0]?.destroyed).to.equal(true)
			const streams = reading.returnValues as fs.ReadStream[]
			expect(streams, 'one read stream, made by clamscan').to.have.length(1)
			expect(streams[0]?.destroyed, 'its file descriptor is closed too, not left open until exit').to.equal(true)
		})

		it('initClamScan wraps the socket factory of the instance it returns, and does not warn', async () => {
			const warn = sinon.stub(console, 'warn')
			clamd = await startFakeClamd('OK')

			const scanner = await initClamScan({ clamdscan: clamd.clamdscan })

			expect(Object.hasOwn(scanner, '_initSocket'), 'own member that shadows the one of the prototype').to.equal(true)
			expect(warn.called).to.equal(false)
		})
	})

	it('the EICAR test file is refused by a fail-closed scan and stays in place', async () => {
		await connect(FOUND, 'unix', false)
		const file = path.join(dir, 'eicar.com')
		writeFileSync(file, EICAR)

		const err = await refusal(() => scanVirus(file, { failClosed: true }))

		expect((err as VirusScanError).code).to.equal('VIRUS_FOUND')
		expect((err as VirusScanError).viruses).to.deep.equal(['Eicar-Test-Signature'])
		expect(readdirSync(dir)).to.include('eicar.com')
	})

	for (const transport of ['unix', 'tcp'] as const) {
		it(`${transport}: a scan limit reported by clamd with AlertExceedsMax is refused as VIRUS_FOUND, name kept`, async () => {
			// clamd.conf AlertExceedsMax yes → over MaxRecursion / MaxFileSize / MaxScanSize = "Heuristics.Limits.Exceeded.* FOUND". docs/code/files.md pin it.
			await connect('Heuristics.Limits.Exceeded.MaxRecursion FOUND', transport, false)

			const err = await refusal(() => uploadTempImage(upload(), { tempDir }))

			expect((err as VirusScanError).code).to.equal('VIRUS_FOUND')
			expect((err as VirusScanError).viruses).to.deep.equal(['Heuristics.Limits.Exceeded.MaxRecursion'])
			expect(readdirSync(tempDir)).to.deep.equal([])
		})
	}
})
