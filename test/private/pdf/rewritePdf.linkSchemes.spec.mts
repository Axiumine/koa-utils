// rewritePdf + linkSchemes: URI action stays only w/ scheme on list. Real mupdf, in this thread. Content rules of strip: rewritePdf.spec.mts.
import { resolvePdfOptions } from '@private/pdf/resolvePdfOptions.mjs'
import { rewritePdf } from '@private/pdf/rewritePdf.mjs'
import { expect } from 'chai'

import type { IReEncodePdfOptions } from '../../../dist/files/reEncodePdf.mjs'
import { newClassicPdf } from '../../helpers/classicPdf.mjs'
import { dumpPdf, newPlainPdf, openPdf, saveCopy } from '../../helpers/pdfFixtures.mjs'

describe('rewritePdf: linkSchemes', () => {
	const rewrite = async (bytes: Uint8Array, options: IReEncodePdfOptions = {}) => {
		const { strip, linkSchemes } = resolvePdfOptions(options)
		return Buffer.from(await rewritePdf(bytes, strip, linkSchemes))
	}

	// 1 URI action in OpenAction; `base` → catalog /URI /Base
	const rewriteAddress = async (address: string, options: IReEncodePdfOptions = {}, base?: string) => {
		const doc = newPlainPdf()
		const root = doc.getTrailer().get('Root')
		if (base !== undefined) root.put('URI', { Base: doc.newString(base) })
		root.put('OpenAction', { S: 'URI', URI: doc.newString(address) })
		return dumpPdf(await rewrite(saveCopy(doc), options))
	}
	const stays = (dump: string) => dump.includes('/S/URI')

	// the 10 addresses the old default kept, now removed by default. Scheme to list = the one that keeps it (none: no list keeps it)
	const addresses: [string, string | undefined][] = [
		['tel:SECRET-ADDRESS', 'tel'],
		['file:///etc/SECRET-ADDRESS', 'file'],
		['file://attacker/share/SECRET-ADDRESS', 'file'],
		['\\\\attacker\\share\\SECRET-ADDRESS', undefined],
		['//attacker/share/SECRET-ADDRESS', undefined],
		['smb://attacker/SECRET-ADDRESS', 'smb'],
		['javascript.example/SECRET-ADDRESS', undefined],
		['xjavascript:SECRET-ADDRESS', 'xjavascript'],
		['javascript:SECRET-ADDRESS', 'javascript'],
		['ftp://example.example/SECRET-ADDRESS', 'ftp']
	]
	for (const [address, scheme] of addresses) {
		it(`removes the address ${address} by default`, async () => {
			expect(stays(await rewriteAddress(address))).to.equal(false)
		})

		it(`${scheme === undefined ? 'removes' : 'keeps'} the address ${address} when ${scheme === undefined ? 'every scheme is listed' : `${scheme} is listed`}`, async () => {
			const linkSchemes = scheme === undefined ? ['http', 'https', 'mailto', 'file', 'smb', 'tel', 'javascript'] : [scheme]
			// javaScript off: a listed `javascript:` address is the only case strip.javaScript would still remove
			const dump = await rewriteAddress(address, { linkSchemes, strip: { javaScript: false } })

			expect(stays(dump)).to.equal(scheme !== undefined)
		})
	}

	it('keeps the web and mail by default, and removes them with an empty list', async () => {
		expect(stays(await rewriteAddress('https://example.example/'))).to.equal(true)
		expect(stays(await rewriteAddress('http://example.example/'))).to.equal(true)
		expect(stays(await rewriteAddress('mailto:someone@example.example'))).to.equal(true)
		expect(stays(await rewriteAddress('https://example.example/', { linkSchemes: [] }))).to.equal(false)
	})

	it('removes the address, not only the marker: the dictionary of the action is emptied', async () => {
		const dump = await rewriteAddress('tel:SECRET-ADDRESS')

		expect(dump).to.not.include('SECRET-ADDRESS')
		expect(dump).to.include('/OpenAction')
	})

	it('keeps a jump that carries an address off the list under /URI: only a URI action is read as one', async () => {
		const doc = newPlainPdf()
		doc
			.getTrailer()
			.get('Root')
			.put('OpenAction', { S: 'GoTo', D: [doc.findPage(0), 'Fit'], URI: doc.newString('tel:SECRET-STRAY') })

		const dump = dumpPdf(await rewrite(saveCopy(doc)))

		expect(dump).to.include('SECRET-STRAY')
		expect(dump).to.include('/S/GoTo')
	})

	it('removes an address in a link annotation and keeps the annotation', async () => {
		const doc = newPlainPdf()
		const link = (uri: string) =>
			doc.addObject({
				Type: 'Annot',
				Subtype: 'Link',
				Rect: [0, 0, 5, 5],
				A: { S: 'URI', URI: doc.newString(uri) }
			})
		doc.findPage(0).put('Annots', [link('tel:SECRET-LINK-TEL'), link('https://kept.example/')])

		const out = await rewrite(saveCopy(doc))
		const dump = dumpPdf(out)

		expect(dump).to.not.include('SECRET-LINK-TEL')
		expect(dump).to.include('kept.example')
		expect(openPdf(out).findPage(0).get('Annots').length).to.equal(2)
	})

	// with a base: address joined to it is judged. Not-joined (own scheme) judged as written
	describe('with a base', () => {
		it('keeps a relative address after a web base and removes it after any other', async () => {
			expect(stays(await rewriteAddress('page.pdf', {}, 'https://example.example/'))).to.equal(true)
			expect(stays(await rewriteAddress('page.pdf', {}, 'tel:'))).to.equal(false)
			expect(stays(await rewriteAddress('page.pdf'))).to.equal(false)
		})

		it('SECURITY: removes a relative address after a base that the list does not name, even when strip.javaScript is off', async () => {
			expect(stays(await rewriteAddress(':alert(1)', { strip: { javaScript: false } }, 'javascript'))).to.equal(false)
			expect(stays(await rewriteAddress('//attacker/share', {}, 'https://example.example/'))).to.equal(false)
			expect(stays(await rewriteAddress('\\\\attacker\\share', {}, 'https://example.example/'))).to.equal(false)
		})

		it('SECURITY: reads an address in upper case, or after a space, as the base builds it', async () => {
			expect(stays(await rewriteAddress('HTTPS://example.example/', {}, 'javascript:'))).to.equal(false)
			expect(stays(await rewriteAddress(' https://example.example/', {}, 'javascript:'))).to.equal(false)
			expect(stays(await rewriteAddress('HTTPS://example.example/', {}, 'https://base.example/'))).to.equal(true)
		})

		it('keeps an address of a scheme of its own whatever the base is', async () => {
			expect(stays(await rewriteAddress('https://example.example/', {}, 'javascript:'))).to.equal(true)
			expect(stays(await rewriteAddress('tel:1', {}, 'https://base.example/'))).to.equal(false)
		})

		// byte order mark → bytes show no scheme → web /Base would join it as relative address. Mark decides: removed, whatever base
		it('SECURITY: removes an address written in UTF-16 or UTF-8 with a mark, after a listed web base, with none and after an unlisted one', async () => {
			const written: [string, Buffer][] = [
				['UTF-16', Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('https://other.example/', 'utf16le').swap16()])],
				['UTF-8', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('https://other.example/')])]
			]
			for (const [name, bytes] of written) {
				for (const base of ['https://base.example/', undefined, 'tel:']) {
					const doc = newPlainPdf()
					const root = doc.getTrailer().get('Root')
					if (base !== undefined) root.put('URI', { Base: doc.newString(base) })
					root.put('OpenAction', { S: 'URI', URI: doc.newByteString(bytes) })

					const dump = dumpPdf(await rewrite(saveCopy(doc)))

					expect(stays(dump), `${name} after ${String(base)}`).to.equal(false)
				}
			}
		})
	})

	// 1 action w/ its address written inside, objs 6.. = alias `5 0 R` → walk visits the action once per alias
	describe('an action behind many aliases', () => {
		const aliased = (aliases: number, address: string) => {
			const objects: Record<number, string> = {
				1: '<< /Type /Catalog /Pages 2 0 R >>',
				2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
				3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>',
				4: '<< /Length 0 >>\nstream\n\nendstream',
				5: `<< /S /URI /URI (${address}) >>`
			}
			for (let at = 0; at < aliases; at++) objects[6 + at] = '5 0 R'
			return newClassicPdf(objects)
		}

		// 40 KB address off the list: cleared at the 1st visit, later visits find an empty dictionary → 2000 aliases cost 1 read
		it('is read once when its address is off the list: the first visit empties it', async () => {
			const bytes = aliased(2000, `tel:${'a'.repeat(40_000)}`)

			const out = await rewrite(bytes)

			expect(openPdf(out).countPages()).to.equal(1)
			expect(dumpPdf(out)).to.not.include('aaaaaaaaaaaaaaaa')
		})

		it('removes a small address that many aliases lead to', async () => {
			const out = await rewrite(aliased(50, 'tel:SECRET-ALIASED'))

			expect(dumpPdf(out)).to.not.include('SECRET-ALIASED')
		})
	})

	it('removes a URI action whose address is too long to be read, on every list', async () => {
		const address = `https://${'a'.repeat(70_000)}`

		expect(stays(await rewriteAddress(address))).to.equal(false)
		expect(stays(await rewriteAddress(address, { linkSchemes: ['javascript'], strip: { javaScript: false } }))).to.equal(false)
	})
})
