// Classic-xref PDFs written by hand. mupdf API never write a wrong offset → hostile files need own writer.
export interface IClassicPdfOptions {
	/** objs whose xref offset point at junk → MuPDF rebuild table (scan whole file) at first read of one */
	broken?: number[]
	/** bytes after `%%EOF` */
	tail?: string
}

const JUNK_OFFSET = 1

/** `objects` numbered 1..n, no gaps */
export function newClassicPdf(objects: Record<number, string>, { broken = [], tail = '' }: IClassicPdfOptions = {}) {
	const numbers = Object.keys(objects).map(Number)
	let text = '%PDF-1.7\n'
	const offsets = new Map<number, number>()
	for (const number of numbers) {
		offsets.set(number, text.length)
		text += `${number} 0 obj\n${objects[number]}\nendobj\n`
	}
	const table = numbers.map((number) => {
		const offset = broken.includes(number) ? JUNK_OFFSET : offsets.get(number)
		return `${String(offset).padStart(10, '0')} 00000 n \n`
	})
	const start = text.length
	text += `xref\n0 ${numbers.length + 1}\n0000000000 65535 f \n${table.join('')}`
	text += `trailer\n<< /Size ${numbers.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n${tail}`
	return Buffer.from(text, 'latin1')
}

const BASE_OBJECTS = {
	1: '<< /Type /Catalog /Pages 2 0 R >>',
	2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
	3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>',
	4: '<< /Length 0 >>\nstream\n\nendstream',
	5: '<< /Foo /Bar >>'
}

/**
 * 5 real objs, small xref → declared count 6. Obj `broken` has wrong offset, file end with obj number `huge` → after
 * rebuild, count = `huge` + 1. Rebuild start late: at `countPages` for obj 1-2, at walk for obj 4-5
 */
export function newLazyRepairPdf(broken: number, huge: number) {
	return newClassicPdf(BASE_OBJECTS, { broken: [broken], tail: `\n${huge} 0 obj\n<< /Foo /Bar >>\nendobj\n` })
}
