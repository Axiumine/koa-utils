// Hostile PDF on purpose: obj 5 (`/Extra` of catalog) sit in Flate obj stream → `body` of millions of values = few KB file.
import { deflateSync } from 'node:zlib'

// xref stream row: type 1 byte, field 2 four bytes (offset, or obj stream number), field 3 absent (0)
const ROW = 5
const JUNK_OFFSET = 1

export interface IObjectStreamPdfOptions {
	/**
	 * text of a 2nd obj in the same stream, obj 7, e.g. an array never closed: MuPDF fail to load the stream at the tail, after it
	 * kept the objs before it → first read of obj 5 answer null, next one the obj
	 */
	tail?: string
	/** table give a wrong offset for the stream → MuPDF rebuild table when obj 5 is first read, in the load pass of the walk */
	damaged?: boolean
}

/** `body` = text of obj 5, e.g. `[1 1 1]` */
export function newObjectStreamPdf(body: string, { tail, damaged = false }: IObjectStreamPdfOptions = {}) {
	const parts: Buffer[] = []
	const offsets: number[] = []
	let length = 0
	const push = (content: string | Buffer) => {
		const part = Buffer.isBuffer(content) ? content : Buffer.from(content, 'latin1')
		parts.push(part)
		length += part.length
	}
	push('%PDF-1.5\n')
	const objects = [
		'<< /Type /Catalog /Pages 2 0 R /Extra 5 0 R >>',
		'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
		'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>'
	]
	objects.forEach((text, at) => {
		offsets.push(length)
		push(`${at + 1} 0 obj\n${text}\nendobj\n`)
	})

	const members = tail === undefined ? [body] : [body, tail]
	const head = `5 0${tail === undefined ? '' : ` 7 ${body.length + 1}`}\n`
	const stream = deflateSync(Buffer.from(head + members.join(' '), 'latin1'), { level: 9 })
	offsets.push(length)
	push(
		`6 0 obj\n<< /Type /ObjStm /N ${members.length} /First ${head.length} /Filter /FlateDecode /Length ${stream.length} >>\nstream\n`
	)
	push(stream)
	push('\nendstream\nendobj\n')

	// obj 0 free; 1-3 in use; 4 = this table; 5 (and 7) in obj stream 6; 6 in use
	const xrefAt = length
	const size = members.length + 6
	const rows = Buffer.alloc(size * ROW)
	const row = (number: number, type: number, field: number) => {
		rows[number * ROW] = type
		rows.writeUInt32BE(field, number * ROW + 1)
	}
	row(1, 1, offsets[0] as number)
	row(2, 1, offsets[1] as number)
	row(3, 1, offsets[2] as number)
	row(4, 1, xrefAt)
	row(5, 2, 6)
	row(6, 1, damaged ? JUNK_OFFSET : (offsets[3] as number))
	if (tail !== undefined) row(7, 2, 6)
	const table = deflateSync(rows)
	push(`4 0 obj\n<< /Type /XRef /Size ${size} /W [1 4 0] /Root 1 0 R /Filter /FlateDecode /Length ${table.length} >>\nstream\n`)
	push(table)
	push(`\nendstream\nendobj\nstartxref\n${xrefAt}\n%%EOF\n`)
	return Buffer.concat(parts)
}
