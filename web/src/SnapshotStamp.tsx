import type { SnapshotStamp as Stamp } from "./api";

/** "2026-12-04 16:22:37 UTC" */
export const utcStamp = (iso: string | null | undefined) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? `${d.toISOString().slice(0, 19).replace("T", " ")} UTC` : "—";
};

/** "4 min" / "2.5 h" / "1.2 days" between two times (b after a) */
export const ageText = (a: string, b: string | number = Date.now()) => {
  const min = ((typeof b === "number" ? b : Date.parse(b)) - Date.parse(a)) / 60_000;
  return min < 1 ? "under a minute" : min < 90 ? `${Math.round(min)} min` : min < 48 * 60 ? `${(min / 60).toFixed(1)} h` : `${(min / 1440).toFixed(1)} days`;
};

/**
 * The chain read a result was computed on: slot and UTC time. When `page` (the pool answer's read)
 * is given and `s` is a different read, says so plainly: the numbers are from a newer read than the header.
 */
export function SnapshotStamp({ s, page, label = "Snapshot", note }: { s: Stamp | null | undefined; page?: { fetchedAt: string; slot?: number } | null; label?: string; note?: string }) {
  if (!s) return null;
  // a different read than the page's, or the server says the requested read was no longer kept
  const other = (!!page && page.fetchedAt !== s.fetchedAt) || s.pinned === false;
  const slots = Object.entries(s.slots).map(([k, v]) => `${k} ${v.toLocaleString()}`).join(", ");
  return (
    <div className={`snapshot-stamp${other ? " stale" : ""}`} role={other ? "status" : undefined}>
      <span className="ss-label">{label}</span>
      <span title={`Read slots: ${slots}. Fees and locks are evaluated at the read time.`}>slot <b>{s.slot.toLocaleString()}</b></span>
      <span><time dateTime={s.fetchedAt}>{utcStamp(s.fetchedAt)}</time></span>
      {other
        ? <span className="ss-warn">a newer read than the rest of the page{page ? <> (slot {page.slot?.toLocaleString() ?? "—"}, {utcStamp(page.fetchedAt)})</> : null}: the earlier one is no longer kept on the server. Reload the pool to put every tab on one read.</span>
        : note && <span className="faint">{note}</span>}
    </div>
  );
}
