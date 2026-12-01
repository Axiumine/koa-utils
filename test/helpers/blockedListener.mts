// Daemon that never accept() = accept queue full. Worker listen w/ backlog 1, then block OWN thread → nobody call accept().
// Fillers fill queue → next SYN dropped by kernel → client socket stay "connecting" (not refused, not connected, no error).
import net from 'node:net'
import { Worker } from 'node:worker_threads'

// CJS script (worker `eval`): block 30 s max, `stop()` terminate sooner
const SCRIPT = `
const { parentPort, workerData } = require('node:worker_threads')
const net = require('node:net')
net.createServer().listen({ host: '127.0.0.1', port: workerData.port, backlog: 1 }, () => {
	parentPort.postMessage('listening')
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000)
})
`

// queue hold backlog + 1 = 2 connections → 4 fillers = 2 queued, 2 stuck connecting
const FILLERS = 4

export interface IBlockedListener {
	/** connections made to fill queue: first ones connected, last ones still `connecting` */
	fillers: net.Socket[]
	stop: () => Promise<void>
}

export async function startBlockedListener(port: number): Promise<IBlockedListener> {
	const worker = new Worker(SCRIPT, { eval: true, workerData: { port } })
	await new Promise<void>((resolve, reject) => {
		worker.once('message', () => resolve())
		worker.once('error', reject)
	})
	const fillers = Array.from({ length: FILLERS }, () => {
		const filler = net.createConnection({ host: '127.0.0.1', port })
		filler.on('error', () => undefined)
		return filler
	})
	// kernel decide on SYN at once, 300 ms = settled
	await new Promise((resolve) => setTimeout(resolve, 300))
	return {
		fillers,
		stop: async () => {
			for (const filler of fillers) filler.destroy()
			await worker.terminate()
		}
	}
}
