/**
 * Swap the last extension of the file name in a path. A path whose file name has no dot is returned unchanged: a dot in
 * a folder name is not an extension.
 *
 * @param filePath
 * @param ext new extension, without the dot
 */
export function replaceExtension(filePath: string, ext: string) {
	return filePath.replace(/\.[^./]+$/, `.${ext}`)
}
