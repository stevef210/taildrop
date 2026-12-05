/**
 * The pool page's navigation on a narrow screen.
 *  - PoolTabBar: the seven tabs in one scrolling row. Edge fades and a "more" arrow show that the row
 *    scrolls, and the active tab is scrolled into view, so every tab is discoverable on a phone.
 *  - ScenarioBar: below 1060 px the scenario form moves under the analysis, so a compact, expandable
 *    bar near the top shows the sale and tolerance and lets them be changed there.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { pct, usd } from "./format";
import "./poolnav.css";

/** `split`: the index of the first tab after a divider (the deeper analysis), labelled `splitLabel` */
export function PoolTabBar<T extends string>({ tabs, tab, onSelect, disabled, split, splitLabel }: {
  tabs: Array<[T, string]>; tab: T; onSelect: (t: T) => void; disabled: boolean; split?: number; splitLabel?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ start: true, end: true });
  const measure = () => {
    const el = ref.current;
    if (!el) return;
    setEdge({ start: el.scrollLeft <= 2, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 2 });
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // keep the active tab visible (a tab opened from a link may sit past the right edge)
  useEffect(() => {
    const el = ref.current, b = el?.querySelector<HTMLButtonElement>(`#tab-${tab}`);
    if (!el || !b) return;
    if (b.offsetLeft < el.scrollLeft || b.offsetLeft + b.offsetWidth > el.scrollLeft + el.clientWidth) {
      el.scrollTo({ left: Math.max(0, b.offsetLeft - 24) });
    }
  }, [tab]);
  // stick right under the site header, whose height changes with the width (two rows on a phone)
  const [top, setTop] = useState<number | null>(null);
  useLayoutEffect(() => {
    const nav = document.querySelector<HTMLElement>(".site-nav");
    if (!nav || getComputedStyle(nav).position !== "sticky") return;
    const set = () => setTop(nav.offsetHeight);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(nav);
    return () => ro.disconnect();
  }, []);
  const idx = tabs.findIndex(([id]) => id === tab);
  return (
    <div className={`tabs-wrap${edge.start ? "" : " more-start"}${edge.end ? "" : " more-end"}`} style={top !== null ? { top } : undefined}>
      <div className="tabs" role="tablist" aria-label="Pool analysis" ref={ref} onScroll={measure}>
        {tabs.map(([id, label], i) => [
          i === split && i > 0 && <span key="split" className="tabs-split" role="presentation">{splitLabel}</span>,
          <button key={id} id={`tab-${id}`} role="tab" aria-selected={tab === id} aria-controls="pool-tabpanel" className={tab === id ? "active" : ""} onClick={() => onSelect(id)} disabled={disabled}>{label}</button>,
        ])}
      </div>
      {!edge.end && (
        <button type="button" className="tabs-more" aria-label="More tabs" title={`${tabs.length} tabs: scroll for more`}
          onClick={() => ref.current?.scrollBy({ left: ref.current.clientWidth * 0.7, behavior: "smooth" })}>›</button>
      )}
      <span className="tabs-count" aria-hidden>{idx + 1} / {tabs.length}</span>
    </div>
  );
}

export function ScenarioBar({ sizeUsd, eps, sym, recorded, loading, onApply }: {
  sizeUsd: number; eps: number; sym: string; recorded: boolean; loading: boolean;
  onApply: (s: { sizeUsd: number; eps: number }) => void;
}) {
  const [size, setSize] = useState(String(sizeUsd));
  const [e, setE] = useState(eps);
  useEffect(() => { setSize(String(sizeUsd)); setE(eps); }, [sizeUsd, eps]);
  const s = Number(size);
  const valid = s >= 1 && Number.isFinite(s);
  const changed = valid && (s !== sizeUsd || Math.abs(e - eps) > 1e-12);
  return (
    <details className="scenario-bar">
      <summary>
        <span className="sb-label">Scenario</span>
        <span className="sb-value">Sell {usd(sizeUsd)} {sym} within {pct(eps, 1)}</span>
        {loading ? <span className="spinner" aria-label="Updating" /> : <span className="sb-edit">{recorded ? "fixed" : "Change"}</span>}
      </summary>
      {recorded ? (
        <p className="sb-note">This recorded read has a fixed scenario. Use <b>Analyze live</b> to change it.</p>
      ) : (
        <form className="sb-form" onSubmit={(ev) => { ev.preventDefault(); if (changed) onApply({ sizeUsd: s, eps: e }); }}>
          <label className="field">Sale size (USD)<input type="number" inputMode="decimal" min={1} value={size} onChange={(ev) => setSize(ev.target.value)} /></label>
          <label className="field">
            <span className="slider-head"><span>Max average discount</span><span className="val">{pct(e, 1)}</span></span>
            <input type="range" min={0.005} max={0.3} step={0.005} value={e} onChange={(ev) => setE(+ev.target.value)} />
          </label>
          <button type="submit" className="btn" disabled={!changed}>Apply</button>
          <p className="sb-note">Reference price, discount basis and the token sold are in the full scenario form below the analysis.</p>
        </form>
      )}
    </details>
  );
}
