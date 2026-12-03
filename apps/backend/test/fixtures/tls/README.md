# TLS test fixtures

**Test-only. Never use these certificates or private keys in production, or for anything other than these tests.** The private keys are public in this repository, so they protect nothing.

They let SafeFetcher tests start a local HTTPS server (`127.0.0.1`, hostname `site.test`) whose certificate must be **rejected**, to prove that certificate errors map to `UpstreamUnreachableError` (docs/adr/0002-safe-fetcher.md, rule 9). Certificate verification is never disabled; no CA is trusted for these tests.

| Files | Certificate | Expected Node.js error code |
|---|---|---|
| `self-signed.crt`, `self-signed.key` | self-signed, `CN=site.test` | `DEPTH_ZERO_SELF_SIGNED_CERT` |
| `untrusted-ca.crt`, `untrusted-ca.key` | `CN=site.test`, signed by a throwaway CA whose key was deleted | `UNABLE_TO_VERIFY_LEAF_SIGNATURE` |

Both are valid until 2126, so the tests don't start failing with `CERT_HAS_EXPIRED`. Expired and hostname-mismatch certificates are only reported as such once the chain is trusted, which would need a CA injection point in `src/`, so those codes are covered by `toFetcherError` unit tests instead.

They are not part of the production build: `tsconfig.build.json` compiles only `src/`.

Regenerate (OpenSSL 3):

```bash
openssl req -x509 -newkey rsa:2048 -nodes -days 36500 -subj "/CN=site.test" \
  -addext "subjectAltName=DNS:site.test" -keyout self-signed.key -out self-signed.crt

openssl req -x509 -newkey rsa:2048 -nodes -days 36500 -subj "/CN=Untrusted Test CA" \
  -keyout ca.key -out ca.crt
openssl req -newkey rsa:2048 -nodes -subj "/CN=site.test" -keyout untrusted-ca.key -out leaf.csr
printf "subjectAltName=DNS:site.test" > san.ext
openssl x509 -req -in leaf.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 36500 \
  -extfile san.ext -out untrusted-ca.crt
rm ca.key ca.crt ca.srl leaf.csr san.ext
```
