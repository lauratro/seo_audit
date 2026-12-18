/**
 * The host of a URL without one leading "www." and a trailing dot; the port
 * is kept. Two URLs with the same siteHost are on the same site for
 * canonical_validity and broken_links (a simple MVP rule: no Public Suffix
 * List, so a subdomain counts as another host).
 */
export function siteHost(url: URL): string {
  const name = url.hostname.replace(/^www\./, '').replace(/\.$/, '');
  return url.port === '' ? name : `${name}:${url.port}`;
}
