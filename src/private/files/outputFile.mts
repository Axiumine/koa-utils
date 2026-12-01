import { promises as fs } from 'fs'

// The output exists before `sharp` writes into it, with the mode asked for: `sharp` writes over a file that is there and keeps
// its mode (measured with sharp 0.35.5 and libvips 8.18.7), while a file it creates itself gets 0666 minus the umask.
//
// A new output is created with `wx`: the call fails with EEXIST when anything is at that path, a regular file or a symlink
// (dangling or not) that somebody planted in the folder included, so the mode asked for cannot be defeated and `sharp` never
// writes through a planted link. When the output is the source file (the caller's own file, which exists), the file is appended
// to with nothing: it keeps its content and its mode.
export async function createOutput(finalFilepath: string, mode: number, inPlace: boolean) {
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the output path of `reEncode`, built from its own input, never from request data
	await fs.writeFile(finalFilepath, '', { mode, flag: inPlace ? 'a' : 'wx' })
}

// The result is on disk when this runs: a result over the cap is not kept. When the output is the source file (`original` is
// what it held before `sharp` wrote over it) the source is put back as it was, with the same inode, mode and owner, because
// writing into a file that exists changes its content only; the call is refused all the same.
export async function refuseOversizeOutput(finalFilepath: string, maxOutputBytes: number, original?: Buffer) {
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the output path of `reEncode`, built from its own input, never from request data
	const { size } = await fs.stat(finalFilepath)
	if (size > maxOutputBytes) {
		// eslint-disable-next-line security/detect-non-literal-fs-filename -- same path as the stat above
		await (original ? fs.writeFile(finalFilepath, original) : fs.rm(finalFilepath))
		throw new Error(`The image is ${size} bytes after the re-encode, over the limit of ${maxOutputBytes}`)
	}
}
