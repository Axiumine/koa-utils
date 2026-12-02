/**
 * Tiny RESP2 server (RESP3 with option `resp3`) on 127.0.0.1, random port. Real node-redis client connect to it → real encoder runs.
 *
 * Why: stub of `redisClient.hSet` never see the wire. node-redis encoder throw TypeError for any non
 * string / Buffer value (ObjectId) → refresh answer 500 on every call, suite stay green. Spec that need
 * the real encoder point a real client here + route `redisClient.multi` / `del` to it.
 * Replies: MULTI → OK, queued command → QUEUED, EXEC → array of queued replies, HGET → `hget` option
 * (default null), HSET / EXPIRE / DEL → 1, anything else (CLIENT SETINFO at connect) → OK.
 * String keys live in `strings`, one map per server, shared by every connection. SETNX → store + 1 when key absent, else keep + 0.
 * SETEX → store + OK (TTL stay in `commands` only, no clock). GET → stored value, or null. Spec seed + read `strings` direct.
 * Inside MULTI a command run at queue time, not at EXEC → same replies for 1 connection, no interleave between connections.
 * Option `refuseHget` → ACL user without HGET: HGET inside MULTI → -NOPERM, EXEC → -EXECABORT, nothing runs.
 * Option `refuseMulti` → ACL user without MULTI (or proxy w/o transactions): MULTI → -NOPERM, so the commands after
 * it are not queued → they run at once, EXEC → -ERR (no MULTI open).
 * Option `resp3` → what installed node-redis 6 speak by default (`DEFAULT_RESP = 3`): HELLO 3 → map reply with `proto` 3 (RESP2
 * mode answer HELLO with OK like any unknown command), absent value → `_` null, not `$-1`. Other replies same bytes in both.
 */
import net from 'node:net'

export interface IFakeRedisOptions {
	// value every HGET answer with: string → bulk string, null → field absent
	hget?: string | null
	// true → HGET refused at queue time (NOPERM), so the whole MULTI abort at EXEC
	refuseHget?: boolean
	// true → MULTI refused (NOPERM): following commands run un-queued, EXEC fails
	refuseMulti?: boolean
	// true → speak RESP3: HELLO 3 answered with a map, null as `_`
	resp3?: boolean
}

export interface IFakeRedisServer {
	url: string
	// string keys (SETNX / SETEX / GET): seed before the act, read back after
	strings: Map<string, string>
	// every command received, as string args, in order
	commands: string[][]
	close(): Promise<void>
}

interface IRead {
	line: string
	next: number
}

function readLine(buf: Buffer, pos: number): IRead | null {
	const end = buf.indexOf('\r\n', pos)
	return end < 0 ? null : { line: buf.toString('utf8', pos, end), next: end + 2 }
}

// one `*N` array of `$len` bulk strings, or null when buffer hold only part of it
function readCommand(buf: Buffer, pos: number): { args: string[]; next: number } | null {
	const head = readLine(buf, pos)
	if (head === null) {
		return null
	}
	const args: string[] = []
	let next = head.next
	for (let i = 0; i < Number(head.line.slice(1)); i++) {
		const size = readLine(buf, next)
		if (size === null) {
			return null
		}
		const end = size.next + Number(size.line.slice(1))
		if (buf.length < end + 2) {
			return null
		}
		args.push(buf.toString('utf8', size.next, end))
		next = end + 2
	}
	return { args, next }
}

const bulk = (value: string | null | undefined): string =>
	value === null || value === undefined ? '$-1\r\n' : `$${Buffer.byteLength(value)}\r\n${value}\r\n`

// SETNX: store only when key absent → 1 stored, 0 kept
function setNx(strings: Map<string, string>, key: string, value: string): string {
	if (strings.has(key)) {
		return ':0\r\n'
	}
	strings.set(key, value)
	return ':1\r\n'
}

// 1 reply per command name: args after the name + server state in, RESP text out
type TReply = (args: string[], hget: string | null, strings: Map<string, string>) => string

const OK = '+OK\r\n'
const ONE = ':1\r\n'

const REPLIES = new Map<string, TReply>([
	['HGET', (_args, hget) => bulk(hget)],
	['GET', ([key = ''], _hget, strings) => bulk(strings.get(key))],
	['SETNX', ([key = '', value = ''], _hget, strings) => setNx(strings, key, value)],
	[
		'SETEX',
		([key = '', , value = ''], _hget, strings) => {
			strings.set(key, value)
			return OK
		}
	],
	['HSET', () => ONE],
	['EXPIRE', () => ONE],
	['DEL', () => ONE]
])

// RESP3 null = `_`, RESP2 null = bulk of length -1
const RESP2_NULL = '$-1\r\n'
const RESP3_NULL = '_\r\n'

function replyFor(command: string[], hget: string | null, strings: Map<string, string>, resp3: boolean): string {
	const [name = '', ...args] = command
	const reply = (REPLIES.get(name.toUpperCase()) ?? (() => OK))(args, hget, strings)
	return resp3 && reply === RESP2_NULL ? RESP3_NULL : reply
}

// HELLO 3 reply: map of 7 pairs, as a real server sends; only `proto` matter to a client
const HELLO3_REPLY =
	'%7\r\n' +
	['server', 'redis', 'version', '7.2.0', 'proto', ':3', 'id', ':1', 'mode', 'standalone', 'role', 'master', 'modules', '*0']
		.map((item) => (item.startsWith(':') || item.startsWith('*') ? `${item}\r\n` : bulk(item)))
		.join('')

interface IConnection {
	inMulti: boolean
	aborted: boolean
	queued: string[]
}

const noperm = (command: string) => `-NOPERM User default has no permissions to run the '${command}' command\r\n`

function onMulti(conn: IConnection, refuseMulti: boolean): string {
	if (refuseMulti) {
		return noperm('multi')
	}
	conn.inMulti = true
	conn.aborted = false
	conn.queued = []
	return '+OK\r\n'
}

function onExec(conn: IConnection): string {
	if (!conn.inMulti) {
		return '-ERR EXEC without MULTI\r\n'
	}
	conn.inMulti = false
	return conn.aborted
		? '-EXECABORT Transaction discarded because of previous errors.\r\n'
		: `*${conn.queued.length}\r\n${conn.queued.join('')}`
}

// reply to one command of one connection; MULTI state lives in `conn`
function respond(
	conn: IConnection,
	args: string[],
	{ hget, refuseHget, refuseMulti, resp3 }: Required<IFakeRedisOptions>,
	strings: Map<string, string>
): string {
	const name = (args[0] ?? '').toUpperCase()
	if (name === 'HELLO' && resp3) {
		return HELLO3_REPLY
	}
	if (name === 'MULTI') {
		return onMulti(conn, refuseMulti)
	}
	if (name === 'EXEC') {
		return onExec(conn)
	}
	if (!conn.inMulti) {
		return replyFor(args, hget, strings, resp3)
	}
	if (refuseHget && name === 'HGET') {
		conn.aborted = true
		return noperm('hget')
	}
	conn.queued.push(replyFor(args, hget, strings, resp3))
	return '+QUEUED\r\n'
}

export async function startFakeRedisServer({
	hget = null,
	refuseHget = false,
	refuseMulti = false,
	resp3 = false
}: IFakeRedisOptions = {}): Promise<IFakeRedisServer> {
	const commands: string[][] = []
	const strings = new Map<string, string>()
	const sockets = new Set<net.Socket>()

	const server = net.createServer((socket) => {
		sockets.add(socket)
		socket.on('close', () => sockets.delete(socket))
		let pending = Buffer.alloc(0)
		const conn: IConnection = { inMulti: false, aborted: false, queued: [] }

		socket.on('data', (chunk: Buffer) => {
			pending = Buffer.concat([pending, chunk])
			for (let cmd = readCommand(pending, 0); cmd !== null; cmd = readCommand(pending, 0)) {
				pending = pending.subarray(cmd.next)
				commands.push(cmd.args)
				socket.write(respond(conn, cmd.args, { hget, refuseHget, refuseMulti, resp3 }, strings))
			}
		})
	})

	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const { port } = server.address() as net.AddressInfo

	return {
		url: `redis://127.0.0.1:${port}`,
		strings,
		commands,
		close: () =>
			new Promise<void>((resolve) => {
				for (const socket of sockets) {
					socket.destroy()
				}
				server.close(() => resolve())
			})
	}
}
