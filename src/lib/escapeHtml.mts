import { escapeHtml as encodeForMail } from '@private/email/escapeHtml.mjs'

/**
 * Escape a value for HTML text content and for a QUOTED attribute value (`"` or `'`).
 *
 * This is the encoder the package uses for every value in its own mails: `&`, `<`, `>`, `"` and `'` become `&amp;`,
 * `&lt;`, `&gt;`, `&quot;` and `&#39;`, and every other character, non-ASCII included, stays as it is. `&` goes first,
 * so an entity already in the input is escaped too (`&lt;` gives `&amp;lt;`) and shows as typed. A number is accepted
 * and gives its `String()` text (`1e21` gives `1e+21`); any other value is stringified with `String(value)`.
 *
 * It is NOT correct for:
 * - a URL: a `javascript:` or `data:` scheme survives. Allow only `http:` and `https:`, then escape the whole URL as an
 *   attribute value;
 * - an UNQUOTED attribute value: a space ends it and the encoder leaves spaces alone;
 * - the inside of `<script>`, `<style>` or an inline event handler: those contexts need their own encoding.
 *
 * Use it in place of `StringLib.cleanHtml` (which only strips complete `<...>` spans) and around the arguments of
 * `StringLib.makeLink`.
 */
export function escapeHtml(value: string | number): string {
	return encodeForMail(value)
}
