/**
 * Destroy an upload stream when it can be: it then frees what its owner keeps for it. A stream without `destroy` (the
 * type allows one) is left as it is.
 *
 * @param source the stream of the upload
 */
export function destroySource(source: NodeJS.ReadableStream) {
	const closable: NodeJS.ReadableStream & { destroy?: () => void } = source
	closable.destroy?.()
}
