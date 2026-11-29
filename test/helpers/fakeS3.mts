// Min in-memory S3, path style: PUT, HEAD, GET, DELETE. No signature check → signature specs need a real server.
import http from 'node:http'
import net from 'node:net'

export interface IFakeObject {
	body: Buffer
	contentType: string | undefined
	cacheControl: string | undefined
}

export interface IFakeS3 {
	endpoint: string
	/** key = `bucket/key` */
	objects: Map<string, IFakeObject>
	/** `METHOD path` of every req */
	requests: string[]
	/** set → answers every req in place of the store */
	override: http.RequestListener | undefined
	stop: () => Promise<void>
}

const NOT_FOUND = '<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchKey</Code><Message>no such key</Message></Error>'

const headersOf = (object: IFakeObject) => ({
	'content-length': object.body.length,
	...(object.contentType === undefined ? {} : { 'content-type': object.contentType }),
	...(object.cacheControl === undefined ? {} : { 'cache-control': object.cacheControl })
})

function read(objects: Map<string, IFakeObject>, key: string, res: http.ServerResponse, withBody: boolean) {
	const object = objects.get(key)
	if (!object) {
		res.writeHead(404, { 'content-type': 'application/xml' }).end(withBody ? NOT_FOUND : undefined)
		return
	}
	res.writeHead(200, headersOf(object)).end(withBody ? object.body : undefined)
}

function store(objects: Map<string, IFakeObject>, key: string, req: http.IncomingMessage, res: http.ServerResponse) {
	const chunks: Buffer[] = []
	req.on('data', (chunk: Buffer) => chunks.push(chunk))
	req.on('end', () => {
		objects.set(key, {
			body: Buffer.concat(chunks),
			contentType: req.headers['content-type'],
			cacheControl: req.headers['cache-control']
		})
		res.writeHead(200).end()
	})
}

export async function startFakeS3(): Promise<IFakeS3> {
	const fake: Omit<IFakeS3, 'endpoint' | 'stop'> = { objects: new Map(), requests: [], override: undefined }
	const server = http.createServer((req, res) => {
		const key = decodeURIComponent(new URL(req.url ?? '/', 'http://fake').pathname.slice(1))
		fake.requests.push(`${req.method} ${key}`)
		if (fake.override) fake.override(req, res)
		else if (req.method === 'PUT') store(fake.objects, key, req, res)
		else if (req.method === 'DELETE') {
			fake.objects.delete(key)
			res.writeHead(204).end()
		} else read(fake.objects, key, res, req.method === 'GET')
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

	return Object.assign(fake, {
		endpoint: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`,
		stop: async () => {
			server.closeAllConnections()
			await new Promise<void>((resolve) => server.close(() => resolve()))
		}
	})
}
