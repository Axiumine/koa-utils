// Min clamd for real NodeClam: PING, SCAN / MULTISCAN <path> (unix socket), zINSTREAM (TCP). Reply = fixed per server.
// reply SILENT → PONG, scan never answered · HANG_UP → scan: conn closed w/o reply · FROZEN → nothing answered
import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const INSTREAM = 'zINSTREAM\0'

export interface IFakeClamd {
	/** `clamdscan` override pointing at this server */
	clamdscan: { socket: string } | { host: string; port: number }
	/** first word of each cmd received */
	commands: string[]
	stop: () => Promise<void>
}

// INSTREAM end = zero-length chunk. Walk length prefixes: data itself may end in 4 zero bytes
const isStreamComplete = (buf: Buffer) => {
	let at = INSTREAM.length
	while (at + 4 <= buf.length) {
		const size = buf.readUInt32BE(at)
		if (size === 0) return true
		at += 4 + size
	}
	return false
}

const finish = (socket: net.Socket, reply: string, wire: string) => {
	if (reply === 'HANG_UP') socket.end()
	else if (reply !== 'SILENT') socket.end(wire)
}

const answer = (socket: net.Socket, buf: Buffer, reply: string, commands: string[]) => {
	if (reply === 'FROZEN') return
	const text = buf.toString('latin1')
	if (text === 'PING') {
		commands.push('PING')
		socket.write('PONG\n')
	} else if (/^(MULTI)?SCAN /.test(text)) {
		const [command, file] = text.split(' ')
		commands.push(command ?? '')
		finish(socket, reply, `${file}: ${reply}\n`)
	} else if (text.startsWith(INSTREAM) && isStreamComplete(buf)) {
		commands.push('INSTREAM')
		finish(socket, reply, `stream: ${reply}\0`)
	}
}

export async function startFakeClamd(reply: string, transport: 'unix' | 'tcp' = 'unix'): Promise<IFakeClamd> {
	const commands: string[] = []
	const open = new Set<net.Socket>()
	// frozen daemon never closes its side, even after client half-close
	const allowHalfOpen = reply === 'SILENT' || reply === 'FROZEN'
	const server = net.createServer({ allowHalfOpen }, (socket) => {
		const chunks: Buffer[] = []
		open.add(socket)
		socket.on('close', () => open.delete(socket))
		socket.on('error', () => socket.destroy())
		socket.on('data', (chunk: Buffer) => {
			chunks.push(chunk)
			answer(socket, Buffer.concat(chunks), reply, commands)
		})
	})
	const dir = mkdtempSync(path.join(os.tmpdir(), 'clamd-'))
	const socketPath = path.join(dir, 'clamd.ctl')

	await new Promise<void>((resolve) => {
		if (transport === 'unix') server.listen(socketPath, resolve)
		else server.listen(0, '127.0.0.1', resolve)
	})

	return {
		clamdscan:
			transport === 'unix' ? { socket: socketPath } : { host: '127.0.0.1', port: (server.address() as net.AddressInfo).port },
		commands,
		stop: async () => {
			for (const socket of open) socket.destroy()
			if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
			rmSync(dir, { recursive: true, force: true })
		}
	}
}
