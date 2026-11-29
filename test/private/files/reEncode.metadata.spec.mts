/**
 * reEncode privacy + orientation guards. Source JPEG carry EXIF, XMP, IPTC, ICC → output carry none, every format.
 * Metadata = hiding place for script payloads, location leak → full strip is the contract.
 */
import { reEncode } from '@private/files/reEncode.mjs'
import { expect } from 'chai'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import sharp from 'sharp'

const MARK = 'SECRET-MARKER'
const XMP = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" dc:format="${MARK}"/></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`

// sharp write no IPTC → hand-built APP13 (Photoshop 8BIM 0x0404, dataset 2:120 caption) spliced after SOI
function withIptc(jpeg: Buffer) {
	const caption = Buffer.from(MARK)
	const iim = Buffer.concat([Buffer.from([0x1c, 0x02, 0x78, 0x00, caption.length]), caption])
	const size = Buffer.alloc(4)
	size.writeUInt32BE(iim.length)
	const pad = Buffer.alloc(iim.length % 2)
	const body = Buffer.concat([Buffer.from('Photoshop 3.0\x008BIM\x04\x04\x00\x00', 'latin1'), size, iim, pad])
	const header = Buffer.from([0xff, 0xed, 0, 0])
	header.writeUInt16BE(body.length + 2, 2)
	return Buffer.concat([jpeg.subarray(0, 2), header, body, jpeg.subarray(2)])
}

// 40×20, left half red, right half blue
function halves() {
	const pixels = Buffer.alloc(40 * 20 * 3)
	for (let i = 0; i < 40 * 20; i++) pixels.set(i % 40 < 20 ? [255, 0, 0] : [0, 0, 255], i * 3)
	return sharp(pixels, { raw: { width: 40, height: 20, channels: 3 } })
}

const rgbAt = async (file: string, x: number, y: number) => {
	const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true })
	const at = (y * info.width + x) * 3
	return [data[at], data[at + 1], data[at + 2]].map((v) => ((v ?? 0) > 128 ? 1 : 0))
}

describe('reEncode — metadata and orientation', () => {
	let dir: string

	beforeEach(() => {
		dir = mkdtempSync(path.join(os.tmpdir(), 'reencode-meta-'))
	})

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true })
	})

	for (const ext of ['jpeg', 'png', 'webp', 'avif'] as const) {
		it(`${ext}: no EXIF, XMP, IPTC or ICC profile in the output`, async () => {
			const tagged = await halves()
				.jpeg()
				.withExif({ IFD0: { Copyright: MARK } })
				.withXmp(XMP)
				.withIccProfile('p3')
				.toBuffer()
			const src = path.join(dir, 'tagged.jpg')
			writeFileSync(src, withIptc(tagged))
			const before = await sharp(src).metadata()
			// sanity: fixture really carry all 4 → empty output below mean stripped, not never present
			expect([before.exif, before.xmp, before.iptc, before.icc].every(Boolean), 'fixture metadata').to.equal(true)

			const out = await reEncode(src, ext)

			const after = await sharp(out).metadata()
			expect(after.exif, 'exif').to.equal(undefined)
			expect(after.xmp, 'xmp').to.equal(undefined)
			expect(after.iptc, 'iptc').to.equal(undefined)
			expect(after.icc, 'icc').to.equal(undefined)
			expect(readFileSync(out).includes(MARK), 'marker bytes').to.equal(false)
		})
	}

	it('EXIF orientation 6 comes out upright: sides swapped, left half on top, tag gone', async () => {
		const src = path.join(dir, 'phone.jpg')
		await halves().jpeg({ quality: 100 }).withMetadata({ orientation: 6 }).toFile(src)
		expect((await sharp(src).metadata()).orientation).to.equal(6)

		const out = await reEncode(src, 'webp')

		const meta = await sharp(out).metadata()
		expect([meta.width, meta.height]).to.deep.equal([20, 40])
		expect(meta.orientation).to.equal(undefined)
		expect(await rgbAt(out, 10, 5)).to.deep.equal([1, 0, 0])
		expect(await rgbAt(out, 10, 35)).to.deep.equal([0, 0, 1])
	})

	it('maxPixels: the exact count passes', async () => {
		const src = path.join(dir, 'a.png')
		await halves().png().toFile(src)

		const out = await reEncode(src, 'webp', 100, { maxPixels: 800 })

		expect(existsSync(out)).to.equal(true)
	})

	it('maxPixels: one over → "Error processing the image", no output, source kept', async () => {
		const src = path.join(dir, 'a.png')
		await halves().png().toFile(src)

		let err: unknown
		try {
			await reEncode(src, 'webp', 100, { maxPixels: 799 })
		} catch (e) {
			err = e
		}

		expect((err as Error).message).to.equal('Error processing the image')
		expect(existsSync(path.join(dir, 'a.webp'))).to.equal(false)
		expect(existsSync(src)).to.equal(true)
	})
})
