// Hostile PDF on purpose: `members` sit in 1 Flate obj stream (obj 6) with a broken obj 99 after them → MuPDF keep the members, fail at the tail → 1st read of each member answer null, next one the member. `broken: false` → no broken tail, every read answer the member. `regular` objs written as is.
import { deflateSync } from 'node:zlib'

// xref stream row: type 1 byte, field 2 four bytes (offset, or obj stream number), field 3 absent (0)
const ROW = 5
const SIZE = 100
const XREF_NUMBER = 4
const STREAM_NUMBER = 6
const BROKEN_NUMBER = 99
const BROKEN = '[ [ [ <<'

export interface IMember {
	number: number
	text: string
}

export interface IMemberPdfOptions {
	/** obj 99 broken after the members, so that the stream cannot be loaded to its end. Default `true`; `false` → members read as is */
	broken?: boolean
}

/** `regular`: text of each obj by number, 1 = catalog. Numbers 4, 6 and 99 (when `broken`) + the numbers of `members` are taken */
export function newMemberPdf(regular: Record<number, string>, members: IMember[], { broken = true }: IMemberPdfOptions = {}) {
	const parts: Buffer[] = []
	const offsets = new Map<number, number>()
	let length = 0
	const push = (content: string | Buffer) => {
		const part = Buffer.isBuffer(content) ? content : Buffer.from(content, 'latin1')
		parts.push(part)
		length += part.length
	}
	push('%PDF-1.5\n')
	for (const [number, text] of Object.entries(regular)) {
		offsets.set(Number(number), length)
		push(`${number} 0 obj\n${text}\nendobj\n`)
	}

	const listed = broken ? [...members, { number: BROKEN_NUMBER, text: BROKEN }] : members
	let head = ''
	let body = ''
	for (const member of listed) {
		head += `${member.number} ${body.length} `
		body += `${member.text} `
	}
	const stream = deflateSync(Buffer.from(head + body, 'latin1'), { level: 9 })
	const streamAt = length
	push(
		`${STREAM_NUMBER} 0 obj\n<< /Type /ObjStm /N ${listed.length} /First ${head.length} /Filter /FlateDecode /Length ${stream.length} >>\nstream\n`
	)
	push(stream)
	push('\nendstream\nendobj\n')

	const xrefAt = length
	// the table holds every number of the members, however many
	const size = Math.max(SIZE, ...listed.map((member) => member.number + 1))
	const rows = Buffer.alloc(size * ROW)
	const row = (number: number, type: number, field: number) => {
		rows[number * ROW] = type
		rows.writeUInt32BE(field, number * ROW + 1)
	}
	for (const [number, offset] of offsets) row(number, 1, offset)
	row(XREF_NUMBER, 1, xrefAt)
	row(STREAM_NUMBER, 1, streamAt)
	for (const member of listed) row(member.number, 2, STREAM_NUMBER)
	const table = deflateSync(rows)
	push(`${XREF_NUMBER} 0 obj\n<< /Type /XRef /Size ${size} /W [1 4 0] /Root 1 0 R /Filter /FlateDecode /Length ${table.length} >>\nstream\n`)
	push(table)
	push(`\nendstream\nendobj\nstartxref\n${xrefAt}\n%%EOF\n`)
	return Buffer.concat(parts)
}
