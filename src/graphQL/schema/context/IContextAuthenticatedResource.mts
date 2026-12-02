import { TCommonHeaders } from '@context/TCommonHeaders.mjs'
import { IncomingHttpHeaders } from 'http'
import { Types } from 'mongoose'

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ stamp: maybeStamp }` */
interface ISessionApi {
	id: Types.ObjectId
	// the `stamp` field of the access hash, copied by authenticatedResourceHandler; absent on a session made before revocation existed
	stamp?: string | undefined
	// disabled?: boolean | 'true'; // no need to read this, user is blocked at resource handler level defined only if true or 'true'
	// deleted?: boolean | 'true'; // no need to read this, user is blocked at resource handler level defined only if true or 'true'
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

type IStateApi = {
	user: ISessionApi
}

export type IContextAuthenticatedResource = {
	state: IStateApi
	request: {
		header?: TCommonHeaders & IncomingHttpHeaders
	}
}
