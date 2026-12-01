/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ maxPixels: maybeLimit }` */
/** The limits of an image re-encode: how big an image may be, and how many may wait for a turn */
export interface IReEncodeLimits {
	/**
	 * limit of width × height of the input (sharp `limitInputPixels`): a larger image is refused. Default 50 331 648, that is
	 * 8192 × 6144, the full-resolution file of most 50 megapixel sensors (48 megapixel files of 8064 × 6048 pass too). A 51
	 * megapixel medium-format file (8256 × 6192 = 51 121 152) needs a `maxPixels` of at least its pixel count
	 */
	maxPixels?: number | undefined
	/** calls that may wait for a turn: a call that finds this many waiting is refused at once. Default 100 */
	maxWaiting?: number | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */
