// Min MariaDB wire server for real mariadb driver: handshake, any login accepted, each COM_QUERY answered OK or ERR.
// Server version string say MariaDB 10.11 → driver treat it as MariaDB. No result sets: only SET-style statements.
// queries = COM_QUERY text in arrival order · connections = sockets accepted · fail = query matching `on` get ERR
// (errno + SQL state of choice, default 1193 + HY000) or, with `drop`, socket destroyed with no answer
import net from 'node:net'

export interface IFakeMariaDB {
	port: number
	/** sql of every COM_QUERY received, in order, all connections */
	queries: string[]
	/** sockets accepted so far */
	connections: () => number
	stop: () => Promise<void>
}

export interface IFakeMariaDBOptions {
	/**
	 * query matching `on` get ERR with `message`. `errno` default 1193 + `sqlState` default HY000 = server without that
	 * system variable. `drop` → socket destroyed mid-statement, nothing sent back (`message` unused)
	 */
	fail?: { on: RegExp; message: string; errno?: number; sqlState?: string; drop?: boolean }
}

const COM_QUIT = 1
const COM_QUERY = 3
const ERR_UNKNOWN_SYSTEM_VARIABLE = 1193
// LONG_FLAG | CONNECT_WITH_DB | PROTOCOL_41 | TRANSACTIONS | SECURE_CONNECTION | MULTI_RESULTS | PS_MULTI_RESULTS | PLUGIN_AUTH
// | CONNECT_ATTRS | PLUGIN_AUTH_LENENC_CLIENT_DATA | SESSION_TRACK. Bit 0 (MYSQL) clear → MariaDB, 32 more capability bits follow.
const SERVER_CAPABILITIES = 0x4 | 0x8 | 0x200 | 0x2000 | 0x8000 | 0x20000 | 0x40000 | 0x80000 | 0x100000 | 0x200000 | 0x800000
const SEED = Buffer.from('abcdefghijklmnopqrst')
const OK = Buffer.from([0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00])

const u16 = (value: number) => {
	const out = Buffer.alloc(2)
	out.writeUInt16LE(value)
	return out
}

const packet = (sequence: number, payload: Buffer) => {
	const head = Buffer.alloc(4)
	head.writeUIntLE(payload.length, 0, 3)
	head.writeUInt8(sequence, 3)
	return Buffer.concat([head, payload])
}

const handshake = () => {
	const threadId = Buffer.alloc(4)
	threadId.writeUInt32LE(1)
	return Buffer.concat([
		Buffer.from([10]),
		Buffer.from('10.11.6-MariaDB-fake\0'),
		threadId,
		SEED.subarray(0, 8),
		Buffer.from([0]),
		u16(SERVER_CAPABILITIES & 0xffff),
		Buffer.from([45]), // utf8mb4_general_ci → driver skip SET NAMES
		u16(2),
		u16(SERVER_CAPABILITIES >>> 16),
		Buffer.from([21]),
		Buffer.alloc(6),
		Buffer.alloc(4), // MariaDB extended capabilities
		SEED.subarray(8),
		Buffer.from([0]),
		Buffer.from('mysql_native_password\0')
	])
}

// SQL state = 5 chars after `#`
const error = (errno: number, sqlState: string, message: string) =>
	Buffer.concat([Buffer.from([0xff]), u16(errno), Buffer.from(`#${sqlState}${message}`)])

export const startFakeMariaDB = async (options: IFakeMariaDBOptions = {}): Promise<IFakeMariaDB> => {
	const queries: string[] = []
	const sockets = new Set<net.Socket>()
	let accepted = 0

	const serve = (socket: net.Socket) => {
		let loggedIn = false
		let pending = Buffer.alloc(0)

		const handle = (sequence: number, payload: Buffer) => {
			if (!loggedIn) {
				loggedIn = true
				socket.write(packet(sequence + 1, OK))
			} else if (payload.readUInt8(0) === COM_QUIT) {
				socket.end()
			} else if (payload.readUInt8(0) === COM_QUERY) {
				const sql = payload.subarray(1).toString()
				queries.push(sql)
				const { fail } = options
				if (fail?.on.test(sql) !== true) {
					socket.write(packet(1, OK))
				} else if (fail.drop === true) {
					socket.destroy()
				} else {
					socket.write(packet(1, error(fail.errno ?? ERR_UNKNOWN_SYSTEM_VARIABLE, fail.sqlState ?? 'HY000', fail.message)))
				}
			} else {
				socket.write(packet(1, OK))
			}
		}

		sockets.add(socket)
		accepted += 1
		socket.on('error', () => undefined)
		socket.on('close', () => sockets.delete(socket))
		socket.on('data', (chunk) => {
			pending = Buffer.concat([pending, Buffer.from(chunk)])
			while (pending.length >= 4 && pending.length >= 4 + pending.readUIntLE(0, 3)) {
				const size = pending.readUIntLE(0, 3)
				handle(pending.readUInt8(3), pending.subarray(4, 4 + size))
				pending = pending.subarray(4 + size)
			}
		})
		socket.write(packet(0, handshake()))
	}

	const server = net.createServer(serve)
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	return {
		port: (server.address() as net.AddressInfo).port,
		queries,
		connections: () => accepted,
		stop: async () => {
			for (const socket of sockets) socket.destroy()
			await new Promise((resolve) => server.close(resolve))
		}
	}
}
