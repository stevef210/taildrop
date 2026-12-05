/**
 * Recently generated Exit Certificates, by sha256 digest, kept as the exact JSON served. A passport's
 * certificate link carries the digest (`digest=`), so while the server still keeps it the link returns the
 * very file the passport names, not a regenerated certificate with a new `generatedAt` (and so a new
 * digest). Bounded by count and total size, least recently used dropped first; a server restart clears it.
 */
export class CertificateStore {
  private byDigest = new Map<string, { pool: string; json: string }>();
  private bytes = 0;

  constructor(private maxEntries = 24, private maxBytes = 32 * 1024 * 1024) {}

  put(digest: string, pool: string, json: string) {
    if (json.length > this.maxBytes) return;
    this.drop(digest);
    this.byDigest.set(digest, { pool, json });
    this.bytes += json.length;
    while (this.byDigest.size > this.maxEntries || this.bytes > this.maxBytes) this.drop(this.byDigest.keys().next().value!);
  }

  /** The stored certificate JSON for this pool and digest (a hit counts as a use), or null. */
  get(pool: string, digest: string): string | null {
    const e = this.byDigest.get(digest);
    if (!e || e.pool !== pool) return null;
    this.byDigest.delete(digest);
    this.byDigest.set(digest, e);
    return e.json;
  }

  size() { return { entries: this.byDigest.size, bytes: this.bytes }; }

  /** request key (pool, read, scenario) → digest of the certificate last served for it */
  private byRequest = new Map<string, string>();

  /**
   * The certificate to serve for one request on one chain read. Two requests for the same read and
   * scenario (the page's certificate download, and the certificate its passport names) produce
   * certificates that differ only in `generatedAt`, and so in `digest`: the passport would name a file
   * the reader never downloaded. When a kept certificate for `key` has identical content apart from
   * those two fields, that one is served; otherwise `cert` is stored and served. Content is compared,
   * not assumed, so a changed result is never replaced by an older file.
   */
  settle<C extends { digest: string; generatedAt: string }>(key: string, pool: string, cert: C): { cert: C; json: string } {
    const prev = this.byRequest.get(key);
    const kept = prev ? this.get(pool, prev) : null;
    if (kept) {
      const old = JSON.parse(kept) as C;
      if (sameContent(old, cert)) return { cert: old, json: kept };
    }
    const json = JSON.stringify(cert);
    this.put(cert.digest, pool, json);
    this.byRequest.delete(key);
    this.byRequest.set(key, cert.digest);
    while (this.byRequest.size > this.maxEntries * 4) this.byRequest.delete(this.byRequest.keys().next().value!);
    return { cert, json };
  }

  private drop(digest: string) {
    const e = this.byDigest.get(digest);
    if (!e) return;
    this.bytes -= e.json.length;
    this.byDigest.delete(digest);
  }
}

/** equal apart from the generation stamp and the digest that covers it */
const sameContent = (a: { digest: string; generatedAt: string }, b: { digest: string; generatedAt: string }) =>
  JSON.stringify({ ...a, generatedAt: "", digest: "" }) === JSON.stringify({ ...b, generatedAt: "", digest: "" });
