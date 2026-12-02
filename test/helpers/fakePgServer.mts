// min PG server for real pg Client. TCP 127.0.0.1. startup → AuthenticationOk + ReadyForQuery, 1st query ('SHOW timezone') → behaviour
// real pg → real 'error' events + socket state. fake client can't
// utc → answer UTC · reset → RST on query · fin → FIN on query · silent → accept TCP, write nothing
// slow → answer UTC after SLOW_ANSWER_MS: login done fast, only session check late
// setBehaviour → applies to next connection only: 1st conn utc, later conn silent
import net from 'node:net'

export type TFakePgBehaviour = 'utc' | 'reset' | 'fin' | 'silent' | 'slow'

// spec timing rely on 1000: realDriver spec 'waiter whose connect then finishes'
const SLOW_ANSWER_MS = 1000

export interface IFakePgServer {
	readonly port: number
	setBehaviour: (behaviour: TFakePgBehaviour) => void
	stop: () => Promise<void>
}

const int32 = (value: number): Buffer => {
	const buffer = Buffer.alloc(4)
	buffer.writeInt32BE(value)
	return buffer
}
const cstr = (text: string): Buffer => Buffer.from(`${text}\0`)
const message = (type: string, body: Buffer): Buffer => Buffer.concat([Buffer.from(type), int32(4 + body.length), body])

const READY = Buffer.concat([
	message('R', int32(0)),
	message('S', Buffer.concat([cstr('TimeZone'), cstr('UTC')])),
	message('K', Buffer.concat([int32(1), int32(2)])),
	message('Z', Buffer.from('I'))
])

// RowDescription of one text column 'TimeZone', one DataRow 'UTC', CommandComplete, ReadyForQuery
const field = Buffer.concat([cstr('TimeZone'), int32(0), Buffer.from([0, 0]), int32(25), Buffer.from([0xff, 0xff]), int32(-1), Buffer.from([0, 0])])
const UTC_ANSWER = Buffer.concat([
	message('T', Buffer.concat([Buffer.from([0, 1]), field])),
	message('D', Buffer.concat([Buffer.from([0, 1]), int32(3), Buffer.from('UTC')])),
	message('C', cstr('SHOW')),
	message('Z', Buffer.from('I'))
])

const QUERY = 0x51

function onQuery(socket: net.Socket, behaviour: TFakePgBehaviour): void {
	if (behaviour === 'reset') socket.resetAndDestroy()
	else if (behaviour === 'fin') socket.end()
	else if (behaviour === 'slow') {
		// unref → late write never hold mocha open. socket gone by then → write error → swallowed by socket error listener
		setTimeout(() => {
			socket.write(UTC_ANSWER)
		}, SLOW_ANSWER_MS).unref()
	} else socket.write(UTC_ANSWER)
}

export async function startFakePgServer(behaviour: TFakePgBehaviour): Promise<IFakePgServer> {
	const sockets = new Set<net.Socket>()
	let current = behaviour
	const server = net.createServer((socket) => {
		// behaviour fixed per connection at accept time
		const mine = current
		sockets.add(socket)
		socket.on('error', () => undefined)
		socket.on('close', () => sockets.delete(socket))
		if (mine === 'silent') return
		let started = false
		socket.on('data', (chunk) => {
			if (!started) {
				started = true
				socket.write(READY)
			} else if (chunk[0] === QUERY) onQuery(socket, mine)
		})
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const { port } = server.address() as net.AddressInfo
	return {
		port,
		setBehaviour: (next) => {
			current = next
		},
		stop: () =>
			new Promise<void>((resolve) => {
				for (const socket of sockets) socket.destroy()
				server.close(() => {
					resolve()
				})
			})
	}
}
