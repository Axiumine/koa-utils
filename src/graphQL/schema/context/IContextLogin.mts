import { TCommonHeaders } from '@context/TCommonHeaders.mjs'
import { ICookies } from '@lib/ICookies.mjs'
import { IncomingHttpHeaders } from 'http'

export type IContextLogin = {
	cookies: ICookies
	// optional: `setLoginCookies` reads the request `Cookie` header, when there is one, to see whether the browser holds the `__Host-` cookie
	request?: {
		header?: TCommonHeaders & IncomingHttpHeaders
	}
}
