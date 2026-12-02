// Dense well-formed PDF: `count` link annots, 200 per Flate obj stream, like program that write long linked docs
import { deflateSync } from 'node:zlib'

// xref stream row: type 1 byte, field 2 four bytes, field 3 four bytes
const ROW = 9
const PER_STREAM = 200
// obj 1 catalog, 2 pages, 3 page, 4 xref stream, annots from 5, obj streams after
const FIRST = 5

/** page 1 list `count` annots, each own obj number, rect, web address */
export function newAnnotationPdf(count: number) {
	const parts: Buffer[] = []
	let length = 0
	const push = (content: string | Buffer) => {
		const part = Buffer.isBuffer(content) ? content : Buffer.from(content, 'latin1')
		parts.push(part)
		length += part.length
	}
	const streams = Math.ceil(count / PER_STREAM)
	const firstStream = FIRST + count
	const rows = Buffer.alloc((firstStream + streams) * ROW)
	const row = (number: number, type: number, field2: number, field3: number) => {
		rows[number * ROW] = type
		rows.writeUInt32BE(field2, number * ROW + 1)
		rows.writeUInt32BE(field3, number * ROW + 5)
	}

	push('%PDF-1.5\n')
	const annots = Array.from({ length: count }, (_, at) => `${FIRST + at} 0 R`).join(' ')
	const objects = [
		'<< /Type /Catalog /Pages 2 0 R >>',
		'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
		`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Annots [${annots}] >>`
	]
	objects.forEach((text, at) => {
		row(at + 1, 1, length, 0)
		push(`${at + 1} 0 obj\n${text}\nendobj\n`)
	})
	for (let stream = 0; stream < streams; stream++) {
		const from = stream * PER_STREAM
		const to = Math.min(count, from + PER_STREAM)
		let header = ''
		let content = ''
		for (let at = from; at < to; at++) {
			header += `${FIRST + at} ${content.length} `
			content += `<</Type /Annot /Subtype /Link /Rect [${at} ${at * 2} ${at + 10} ${at * 2 + 10}] /Border [0 0 0] /A <</S /URI /URI (http://example.com/page/${at})>> /F 4>> `
			row(FIRST + at, 2, firstStream + stream, at - from)
		}
		const body = deflateSync(Buffer.from(header + content, 'latin1'), { level: 9 })
		row(firstStream + stream, 1, length, 0)
		push(
			`${firstStream + stream} 0 obj\n<< /Type /ObjStm /N ${to - from} /First ${header.length} /Filter /FlateDecode /Length ${body.length} >>\nstream\n`
		)
		push(body)
		push('\nendstream\nendobj\n')
	}

	const xrefAt = length
	row(4, 1, xrefAt, 0)
	const table = deflateSync(rows)
	push(
		`4 0 obj\n<< /Type /XRef /Size ${firstStream + streams} /W [1 4 4] /Root 1 0 R /Filter /FlateDecode /Length ${table.length} >>\nstream\n`
	)
	push(table)
	push(`\nendstream\nendobj\nstartxref\n${xrefAt}\n%%EOF\n`)
	return Buffer.concat(parts)
}
