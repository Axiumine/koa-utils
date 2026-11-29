import { createLimiter } from '@private/lib/createLimiter.mjs'
import { resolvePdfOptions } from '@private/pdf/resolvePdfOptions.mjs'
import { runInWorker } from '@private/pdf/runInWorker.mjs'
import { promises as fs } from 'fs'
import { availableParallelism } from 'os'

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ links: maybeValue }` */
export interface IPdfStripOptions {
	/** JavaScript actions, document scripts and XFA forms. Default `true` */
	javaScript?: boolean | undefined
	/** the other actions: launch a program, send or import form data, open another file, play media. Default `true` */
	actions?: boolean | undefined
	/** attached and associated files, file attachment annotations, portfolios. Default `true` */
	embeddedFiles?: boolean | undefined
	/** screen, movie, sound, 3D and rich media annotations. Default `true` */
	multimedia?: boolean | undefined
	/** document information, XMP, private application data, thumbnails. Default `true` */
	metadata?: boolean | undefined
	/** actions that open a web address. Default `false` */
	links?: boolean | undefined
	/** form fields, with the values they show. Default `false` */
	forms?: boolean | undefined
	/** comments, highlights, stamps and the other markup annotations. Default `false` */
	annotations?: boolean | undefined
}

export interface IReEncodePdfOptions {
	/** what to remove */
	strip?: IPdfStripOptions | undefined
	/** milliseconds the work on one file may take, waiting for a turn not counted. Default 30 000 */
	timeout?: number | undefined
	/** calls that may wait for a turn: a call that finds this many waiting is refused at once. Default 100 */
	maxWaiting?: number | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

// a thread running MuPDF takes tens of megabytes: further calls wait for their turn
const inTurn = createLimiter(Math.min(4, availableParallelism()), 'Too many PDF files are waiting to be re-encoded')

/**
 * Write a PDF again, in place, from its parsed objects, and remove what `options.strip` asks for. Text stays text: the
 * pages are not turned into images. The new file holds no earlier version, no unused object and no encryption.
 *
 * Each call runs in a worker thread of its own, so the event loop is not blocked and the memory MuPDF takes is released
 * with the thread. A thread costs some tens of milliseconds and megabytes: at most four run at once in a process (one per
 * core on a smaller machine), further calls wait, `maxWaiting` of them at most. A thread that takes longer than `timeout`
 * is ended.
 *
 * Needs the optional peer `mupdf`, loaded in the worker.
 *
 * @param filePath
 * @param options without `strip`, scripts, actions, embedded files, multimedia and metadata are removed; `timeout` is
 * 30 000 ms and `maxWaiting` 100
 * @returns `filePath`
 * @throws TypeError for an invalid option, before the file is read. `Error` for a password protected file, a file without
 * pages, one MuPDF cannot read, one that takes too long or a line of waiting calls that is full; the file is then left as
 * it was. A write that fails (a full disk) can leave it partly written
 */
export async function reEncodePdf(filePath: string, options: IReEncodePdfOptions = {}): Promise<string> {
	const { strip, timeout, maxWaiting } = resolvePdfOptions(options)
	return await inTurn(async () => {
		// eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is the caller's own, nothing here builds it from request data
		const bytes = await fs.readFile(filePath)
		const script = new URL('../private/pdf/rewritePdfWorker.mjs', import.meta.url)
		const rewritten = (await runInWorker(script, { bytes, strip }, timeout)) as Uint8Array
		// eslint-disable-next-line security/detect-non-literal-fs-filename -- same path as the read above
		await fs.writeFile(filePath, rewritten)
		return filePath
	}, maxWaiting)
}
