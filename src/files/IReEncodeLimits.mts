/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ maxPixels: maybeLimit }` */
/** The limits of an image re-encode: how big an image may be, how many may wait for a turn, how long one may take, how big the result may be */
export interface IReEncodeLimits {
	/**
	 * limit of width × height of the input (sharp `limitInputPixels`): a larger image is refused. Default 50 331 648, that is
	 * 8192 × 6144, the full-resolution file of most 50 megapixel sensors (48 megapixel files of 8064 × 6048 pass too). A 51
	 * megapixel medium-format file (8256 × 6192 = 51 121 152) needs a `maxPixels` of at least its pixel count
	 */
	maxPixels?: number | undefined
	/** calls that may wait for a turn: a call that finds this many waiting is refused at once. Default 100 */
	maxWaiting?: number | undefined
	/**
	 * milliseconds the work on one image may take, waiting for a turn not counted. Default 120 000. A whole number from 1 to
	 * 3 600 000. It is handed to `sharp` as whole seconds, rounded up (`sharp` takes whole seconds from 1 to 3600), so 1 to
	 * 1000 mean one second and 1001 two. `sharp` starts the clock when it opens the input and looks at it about once a second;
	 * when it has run out, the work stops and the place goes to the next call. Measured, it stops the lossless and the lossy WebP
	 * encode, and **it does not interrupt a JPEG or a PNG output**: `reEncodeToJpeg` and `reEncodeToPng` are bounded by the
	 * content only (images of noise at the default `maxPixels`: about 2 s as JPEG and 18 s as PNG)
	 */
	timeout?: number | undefined
	/**
	 * largest result in bytes. No default: without it the result can be many times the size of the input (a 4.3 MB JPEG of
	 * noise became a 63 MB lossless WebP). A result over the cap is removed and the call is refused, after it was written, so
	 * the cap bounds what is kept and not the disk used while the file is written. When the output is the source file (its
	 * extension already is the target one, as in `reEncodeToJpeg('photo.jpeg')`) the source is written back as it was before the
	 * call and nothing is removed. A whole number from 1
	 */
	maxOutputBytes?: number | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */
