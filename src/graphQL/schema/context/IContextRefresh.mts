import { TCommonHeaders } from '@context/TCommonHeaders.mjs'
import { ICookies } from '@lib/ICookies.mjs'
import { IncomingHttpHeaders } from 'http'
import { Types } from 'mongoose'

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ stamp: maybeStamp }` */
interface ISessionAuthenticated {
	id: Types.ObjectId
	refreshToken: string
	// the mark this session was validated against (set by authenticatedAuthorizationHandler); the successor session inherits it
	stamp?: string | undefined
	// disabled?: boolean | 'true'; // no need to read this, user is blocked at resource handler level defined only if true or 'true'
	// deleted?: boolean | 'true'; // no need to read this, user is blocked at resource handler level defined only if true or 'true'
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

type IStateAuthenticated = {
	user: ISessionAuthenticated
}

export type IContextRefresh = {
	state: IStateAuthenticated
	cookies: ICookies
	request: {
		header?: TCommonHeaders & IncomingHttpHeaders
	}
}
