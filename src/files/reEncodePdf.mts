import { createLimiter } from '@private/lib/createLimiter.mjs'
import { resolvePdfOptions } from '@private/pdf/resolvePdfOptions.mjs'
import { runInWorker } from '@private/pdf/runInWorker.mjs'
import { promises as fs } from 'fs'
import { availableParallelism } from 'os'

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ links: maybeValue }` */
export interface IPdfStripOptions {
	/** JavaScript actions, document scripts, XFA forms and `javascript:` addresses (which `linkSchemes` removes as well, unless it names `javascript`). Default `true` */
	javaScript?: boolean | undefined
	/** the other actions: launch a program, send or import form data, open another file, play media. Default `true` */
	actions?: boolean | undefined
	/** attached and associated files, file attachment annotations, portfolios. Default `true` */
	embeddedFiles?: boolean | undefined
	/** screen, movie, sound, 3D and rich media annotations. Default `true` */
	multimedia?: boolean | undefined
	/** document information, XMP, private application data, thumbnails. Default `true` */
	metadata?: boolean | undefined
	/** every action that opens an address, whatever its scheme: the strictest choice, for a file you do not trust. Default `false`, and then `linkSchemes` decides which addresses stay */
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
	/**
	 * the schemes an address may have to stay in the file, in lower case and without the colon. An action that opens an address
	 * of another scheme, or of none, loses its action, whatever `strip.links` says. Default `['http', 'https', 'mailto']`
	 */
	linkSchemes?: readonly string[] | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

// A thread running MuPDF takes tens of megabytes for an ordinary file and up to 1.03 GiB for the largest that passes or for a
// hostile one, 3.6 GiB for four at once (measured, refused files included: `docs/code/files.md`): further calls wait for
// their turn
const inTurn = createLimiter(Math.min(4, availableParallelism()), 'Too many PDF files are waiting to be re-encoded')

// The heap of JavaScript of one thread, where MuPDF hands every value it is asked for as a wrapper. The memory of MuPDF itself
// is the WebAssembly one, bounded in the thread (`limitWasmMemory`): this limit does not see it
const THREAD_LIMITS = { maxOldGenerationSizeMb: 256 }

/**
 * Write a PDF again, in place, from its parsed objects, and remove what `options.strip` asks for. Text stays text: the
 * pages are not turned into images. The new file holds no earlier version, no unused object and no encryption.
 *
 * Each call runs in a worker thread of its own, so the event loop is not blocked and the memory MuPDF takes is released
 * with the thread. A thread costs some tens of milliseconds and megabytes for an ordinary file, and up to 1.03 GiB for a large
 * or a hostile one, refused or not (3.6 GiB for four at once, measured: `docs/code/files.md`, which says to budget 4.5 GiB):
 * at most four run at once in a process (one per core on a smaller machine), further calls wait, `maxWaiting` of them at
 * most. A thread that takes longer than `timeout` is ended, and nothing else bounds the time: a small file can use all of
 * it, so pass a lower `timeout` for a source you do not trust.
 *
 * Needs the optional peer `mupdf`, loaded in the worker.
 *
 * @param filePath
 * @param options without `strip`, scripts, actions, embedded files, multimedia and metadata are removed; `timeout` is
 * 30 000 ms, `maxWaiting` 100 and `linkSchemes` `['http', 'https', 'mailto']`: an address of another scheme, or of none (judged
 * after the `/Base` of the file is put in front of it, so none without a base), loses its action, `javascript:` ones too
 * unless `linkSchemes` names `javascript` and `strip.javaScript` is off
 * @returns `filePath`
 * @throws TypeError for an invalid option, before the file is read. `Error` for a password protected file, a file without
 * pages, one that declares more objects than its size allows (10 000 plus one for each 4 bytes, 500 000 at most), one
 * that holds more values than its size allows (500 000 plus 4 for each byte, 4 000 000 at most), one that makes MuPDF ask
 * for more memory than 128 MiB plus 32 bytes for each byte of the file, 1 KiB for each object and 256 bytes for each value
 * it may hold, and 512 MiB at the most (a file of 106 MB or more, whatever it holds, and one of 60 to 80 MB or more with tens of
 * thousands of objects), one that
 * needs more than 256 MB of the heap of its thread, one MuPDF cannot read, one that is rebuilt by MuPDF again while it is
 * walked for the second time, one that takes too long or a line of waiting calls that is full; the file is then left as it
 * was. Also `Error` in a process started with `--frozen-intrinsics`, where the memory limit cannot be set. A write that
 * fails (a full disk) can leave it partly written. A file that MuPDF rebuilds while its objects are walked (an object with
 * a wrong offset) is walked again once
 */
export async function reEncodePdf(filePath: string, options: IReEncodePdfOptions = {}): Promise<string> {
	const { strip, timeout, maxWaiting, linkSchemes } = resolvePdfOptions(options)
	return await inTurn(async () => {
		// eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is the caller's own, nothing here builds it from request data
		const bytes = await fs.readFile(filePath)
		const script = new URL('../private/pdf/rewritePdfWorker.mjs', import.meta.url)
		const rewritten = (await runInWorker(script, { bytes, strip, linkSchemes }, timeout, THREAD_LIMITS)) as Uint8Array
		// eslint-disable-next-line security/detect-non-literal-fs-filename -- same path as the read above
		await fs.writeFile(filePath, rewritten)
		return filePath
	}, maxWaiting)
}
