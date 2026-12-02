// Hostile PDF on purpose: tiny file, xref stream declare `count` objects. Only objs 1-4 exist, rest free → Flate squeeze table ~1000:1.
import { deflateSync } from 'node:zlib'

// xref stream row: type 1 byte, offset 2 bytes, generation 1 byte
const ROW = 4

/** `count` > 4: file hold 4 real objs */
export function newXrefBombPdf(count: number) {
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
		'<< /Type /Catalog /Pages 2 0 R >>',
		'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
		'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>'
	]
	objects.forEach((body, at) => {
		offsets.push(length)
		push(`${at + 1} 0 obj\n${body}\nendobj\n`)
	})
	offsets.push(length)

	// obj 0 free gen 255; obj 1-4 in use; rest zeros = free
	const rows = Buffer.alloc(count * ROW)
	rows[3] = 255
	offsets.forEach((offset, at) => {
		rows[(at + 1) * ROW] = 1
		rows.writeUInt16BE(offset, (at + 1) * ROW + 1)
	})
	const table = deflateSync(rows, { level: 9 })
	push(`4 0 obj\n<< /Type /XRef /Size ${count} /W [1 2 1] /Root 1 0 R /Filter /FlateDecode /Length ${table.length} >>\nstream\n`)
	push(table)
	push(`\nendstream\nendobj\nstartxref\n${offsets[3]}\n%%EOF\n`)
	return Buffer.concat(parts)
}

/**
 * Old classic table, then `sections` xref streams chained by `/Prev`, each `count` entries wide from obj 10 on. Few KB each
 * (zeros squeeze 1000:1), MuPDF alloc 1 table per section at open → `sections` x `count` x 32 B
 */
export function newXrefChainPdf(sections: number, count: number) {
	const parts: Buffer[] = []
	let length = 0
	const push = (content: string | Buffer) => {
		const part = Buffer.isBuffer(content) ? content : Buffer.from(content, 'latin1')
		parts.push(part)
		length += part.length
	}
	push('%PDF-1.5\n')
	const offsets: number[] = []
	const objects = [
		'<< /Type /Catalog /Pages 2 0 R >>',
		'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
		'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>'
	]
	objects.forEach((body, at) => {
		offsets.push(length)
		push(`${at + 1} 0 obj\n${body}\nendobj\n`)
	})
	let previous = length
	const entries = offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
	push(`xref\n0 4\n0000000000 65535 f \n${entries}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${previous}\n%%EOF\n`)

	// one byte per entry (type 0 = free), offset and generation absent
	const table = deflateSync(Buffer.alloc(count - 10), { level: 9 })
	for (let section = 0; section < sections; section++) {
		const at = length
		push(
			`${10 + section} 0 obj\n<< /Type /XRef /Size ${count} /Index [10 ${count - 10}] /W [1 0 0] /Root 1 0 R /Prev ${previous} /Filter /FlateDecode /Length ${table.length} >>\nstream\n`
		)
		push(table)
		push(`\nendstream\nendobj\nstartxref\n${at}\n%%EOF\n`)
		previous = at
	}
	return Buffer.concat(parts)
}
