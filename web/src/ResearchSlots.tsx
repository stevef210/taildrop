/**
 * Two research results the pool page shows once they are wired in. Both slots are in place and render
 * nothing until they get data, so the page never shows an empty promise:
 *
 *  - IndependenceSlot, "Independence of the LP wallets" (reports/independence.json): rendered in the
 *    "Who controls the exit" tab, after the holders and the exit anatomy (App.tsx PoolView, tab "holders").
 *  - RoutedExitSlot, "Routed exit (Jupiter)" (reports/routed-exit.json): rendered in "Market & venues",
 *    after the route to settlement (App.tsx PoolView, tab "market").
 *
 * To wire one: load the report (for example a static route like /api/panel-latest), pick this pool's entry,
 * and pass it as `data` where PoolView renders the slot (it passes `null` today, see `research` there).
 * Until a purpose-built renderer replaces it, an entry shows as a labelled list of its top-level values.
 */
import type { ReactNode } from "react";

/** one pool's entry in a report; the reports' exact schemas belong to their producers */
export type ResearchEntry = Record<string, unknown>;

function SlotFrame({ id, title, sub, children }: { id: string; title: string; sub: string; children: ReactNode }) {
  return (
    <section className="panel research-slot" id={id} aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{title}</h2>
      <p className="sub">{sub}</p>
      {children}
    </section>
  );
}

const show = (v: unknown): string => (typeof v === "number" ? v.toLocaleString("en-US", { maximumSignificantDigits: 6 }) : typeof v === "string" ? v : typeof v === "boolean" ? (v ? "yes" : "no") : v === null ? "—" : JSON.stringify(v));

/** A placeholder body: the entry's top-level values, labelled by key. */
function Entry({ data }: { data: ResearchEntry }) {
  return <dl className="kvlist research-kv">{Object.entries(data).filter(([k]) => k !== "pool").map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{show(v)}</dd></div>)}</dl>;
}

/** "Independence of the LP wallets": whether the wallets that can stop the sale act independently. */
export function IndependenceSlot({ data }: { pool: string; data: ResearchEntry | null }) {
  if (!data) return null;
  return (
    <SlotFrame id="independence" title="Independence of the LP wallets" sub="Whether the wallets that could stop this sale look like separate actors, or move together.">
      <Entry data={data} />
    </SlotFrame>
  );
}

/** "Routed exit (Jupiter)": the sale routed across venues by Jupiter, against this pool alone. */
export function RoutedExitSlot({ data }: { pool: string; data: ResearchEntry | null }) {
  if (!data) return null;
  return (
    <SlotFrame id="routed-exit" title="Routed exit (Jupiter)" sub="The same sale routed by Jupiter across every venue, next to this pool alone.">
      <Entry data={data} />
    </SlotFrame>
  );
}
