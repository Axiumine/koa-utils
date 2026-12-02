import { isHttpLinkBase } from './messageParts.mjs'

/**
 * The link base the mail library builds its links on: `APP_DOMAIN` as written, or the text `undefined` when the
 * variable is unset. A plain read, never a check and never a throw: `SocketLabsLib` reads it in its constructor, which
 * runs at module scope in consumer code and on the login path.
 */
export function readAppLinkBase(): string {
	return `${process.env['APP_DOMAIN']}`
}

/**
 * Whether `APP_DOMAIN` is a base every link of the mail library can be built on: an absolute `http:` / `https:` URL
 * with no user name, password, control character or whitespace (the test `httpLinkBase` applies before a link is built).
 *
 * `signUp` asks it before any write. The same text, read the same way, is what the activation mail is sent with later:
 * a base that fails here would fail there, after the row was committed.
 */
export function isAppLinkBaseUsable(): boolean {
	return isHttpLinkBase(readAppLinkBase())
}
