// Dense well-formed PDF: `count` empty dicts, all listed by catalog, 200 per Flate obj stream → most objects, least bytes, ~no values.
// Pad stream of `count * 4` zero bytes → size of real file
import { deflateSync } from 'node:zlib'

// xref stream row: type 1 byte, field 2 four bytes, field 3 four bytes
const ROW = 9
const PER_STREAM = 200
// obj 1 catalog, 2 pages, 3 page, 4 xref stream, 5 list of dicts, dicts from 6, obj streams after, then pad stream
const FIRST = 6

export function newObjectDensePdf(count: number) {
	const parts: Buffer[] = []
	let length = 0
	const push = (content: string | Buffer) => {
		const part = Buffer.isBuffer(content) ? content : Buffer.from(content, 'latin1')
		parts.push(part)
		length += part.length
	}
	const streams = Math.ceil(count / PER_STREAM)
	const listStream = FIRST + count
	const firstStream = listStream + 1
	const padNumber = firstStream + streams
	const rows = Buffer.alloc((padNumber + 1) * ROW)
	const row = (number: number, type: number, field2: number, field3: number) => {
		rows[number * ROW] = type
		rows.writeUInt32BE(field2, number * ROW + 1)
		rows.writeUInt32BE(field3, number * ROW + 5)
	}
	const objectStream = (number: number, numbers: number[], texts: string[]) => {
		let header = ''
		let content = ''
		texts.forEach((text, at) => {
			header += `${numbers[at]} ${content.length} `
			content += `${text} `
			row(numbers[at]!, 2, number, at)
		})
		const body = deflateSync(Buffer.from(header + content, 'latin1'), { level: 9 })
		row(number, 1, length, 0)
		push(`${number} 0 obj\n<< /Type /ObjStm /N ${texts.length} /First ${header.length} /Filter /FlateDecode /Length ${body.length} >>\nstream\n`)
		push(body)
		push('\nendstream\nendobj\n')
	}

	push('%PDF-1.5\n')
	const objects = [
		'<< /Type /Catalog /Pages 2 0 R /Extra 5 0 R >>',
		'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
		'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>'
	]
	objects.forEach((text, at) => {
		row(at + 1, 1, length, 0)
		push(`${at + 1} 0 obj\n${text}\nendobj\n`)
	})
	objectStream(listStream, [5], [`[${Array.from({ length: count }, (_, at) => `${FIRST + at} 0 R`).join(' ')}]`])
	for (let stream = 0; stream < streams; stream++) {
		const from = stream * PER_STREAM
		const numbers = Array.from({ length: Math.min(count, from + PER_STREAM) - from }, (_, at) => FIRST + from + at)
		objectStream(
			firstStream + stream,
			numbers,
			numbers.map(() => '<<>>')
		)
	}
	row(padNumber, 1, length, 0)
	push(`${padNumber} 0 obj\n<< /Length ${count * 4} >>\nstream\n`)
	push(Buffer.alloc(count * 4))
	push('\nendstream\nendobj\n')

	const xrefAt = length
	row(4, 1, xrefAt, 0)
	const table = deflateSync(rows)
	push(
		`4 0 obj\n<< /Type /XRef /Size ${padNumber + 1} /W [1 4 4] /Root 1 0 R /Filter /FlateDecode /Length ${table.length} >>\nstream\n`
	)
	push(table)
	push(`\nendstream\nendobj\nstartxref\n${xrefAt}\n%%EOF\n`)
	return Buffer.concat(parts)
}
