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

  private drop(digest: string) {
    const e = this.byDigest.get(digest);
    if (!e) return;
    this.bytes -= e.json.length;
    this.byDigest.delete(digest);
  }
}
