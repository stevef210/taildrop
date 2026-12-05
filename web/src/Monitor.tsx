/**
 * Exit Monitor (#/monitor): watch an execution requirement, not a price. Watches live in this
 * browser's localStorage (no account); they are checked against /api/pool when the page opens and
 * on an interval while it stays open, and raise browser notifications only after the user opts in.
 * The rules, dedupe and staleness are in monitor-model.ts; "Ask the panel" is scenario-parse.ts.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { api, type ApiError, type PanelLatest } from "./api";
import {
  MAX_WATCHES, STORE_KEY, emptyAlertState, evaluateAlerts, makeWatch, minutes, normaliseSpec, parseStore, readFromAnalysis,
  requirementText, serializeStore, staleAfterFor, statusOf, watchHref, watchQuery, type Alert, type MonitorStore, type Watch, type WatchRead,
} from "./monitor-model";
import { EXAMPLES, answerFromPanel, modeText, parseScenario, type PanelMatch } from "./scenario-parse";
import { costRealism, legText } from "./cost-realism";
import { pct, quorumText, short, usd } from "./format";
import { EPS_INPUT, SIZE_INPUT } from "./inputs";
import "./monitor.css";

const load = (): MonitorStore => {
  try { return parseStore(localStorage.getItem(STORE_KEY)); } catch { return parseStore(null); }
};
const save = (s: MonitorStore) => {
  try { localStorage.setItem(STORE_KEY, serializeStore(s)); } catch { /* private mode or full: the page still works for this visit */ }
};
const utc = (iso: string | null | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return "—";
  return `${new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: "UTC" })} UTC`;
};
const signedPct = (x: number | null) => (x === null || !Number.isFinite(x) ? "—" : `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(Math.abs(x) < 0.1 ? 1 : 0)} %`);

type NotifyState = "unsupported" | NotificationPermission;
const notifyState = (): NotifyState => (typeof Notification === "undefined" ? "unsupported" : Notification.permission);

/** The store, kept in step with localStorage and with other open tabs. */
function useMonitorStore(): [MonitorStore, (f: (s: MonitorStore) => MonitorStore) => MonitorStore] {
  const [store, setStore] = useState<MonitorStore>(load);
  useEffect(() => {
    const f = (e: StorageEvent) => { if (e.key === STORE_KEY) setStore(load()); };
    window.addEventListener("storage", f);
    return () => window.removeEventListener("storage", f);
  }, []);
  // always start from what is stored now (another tab may have written since this one rendered)
  const update = (f: (s: MonitorStore) => MonitorStore) => { const next = f(load()); save(next); setStore(next); return next; };
  return [store, update];
}

export default function Monitor({ query }: { query: URLSearchParams }) {
  const [store, update] = useMonitorStore();
  const [now, setNow] = useState(() => new Date());
  const [notify, setNotify] = useState<NotifyState>(notifyState);
  const [progress, setProgress] = useState<{ done: number; total: number; current: string | null; currentId: string | null } | null>(null);
  const running = useRef(false);
  /** single watches asked for while a cycle runs: checked right after it */
  const pending = useRef<Watch[]>([]);

  /* -------- checking -------- */
  const notifyAlerts = (w: Watch, alerts: Alert[]) => {
    if (!alerts.length || notifyState() !== "granted") return;
    const top = alerts.find((a) => a.severity === "critical") ?? alerts[0];
    try {
      // one notification per watch per read; the tag makes a newer one replace an older one
      new Notification(top.title, { body: alerts.map((a) => a.body).join("\n"), tag: `taildrop-${w.id}` });
    } catch { /* some browsers only allow notifications from a service worker */ }
  };

  const checkOne = async (w: Watch): Promise<"ok" | "rate-limited" | "error"> => {
    try {
      const a = await api.pool(w.pool, watchQuery(w));
      const r = readFromAnalysis(a, w, new Date());
      let raised: Alert[] = [];
      update((s) => {
        if (!s.watches.some((x) => x.id === w.id)) return s; // removed meanwhile
        const res = evaluateAlerts(w, s.alertState[w.id] ?? emptyAlertState(), r, s.settings, new Date());
        raised = res.alerts;
        const errors = { ...s.errors }; delete errors[w.id];
        const watches = s.watches.map((x) => (x.id === w.id && r.name && x.name !== r.name ? { ...x, name: r.name } : x));
        return { ...s, watches, reads: { ...s.reads, [w.id]: r }, errors, alertState: { ...s.alertState, [w.id]: res.state }, log: [...res.alerts.slice().reverse(), ...s.log].slice(0, 50) };
      });
      notifyAlerts(w, raised);
      return "ok";
    } catch (e) {
      const err = e as ApiError;
      const message = err.status === 429 ? `rate limited by the server${err.retryAfter ? ` (retry in ${err.retryAfter} s)` : ""}` : err.message;
      update((s) => ({ ...s, errors: { ...s.errors, [w.id]: { at: new Date().toISOString(), message } } }));
      return err.status === 429 ? "rate-limited" : "error";
    }
  };

  const runCycle = async (only?: Watch) => {
    if (running.current) { if (only) pending.current.push(only); return; }
    running.current = true;
    const s = update((x) => (only ? x : { ...x, lastCycleAt: new Date().toISOString() }));
    const list = only ? [only] : s.watches;
    try {
      for (let i = 0; i < list.length; i++) {
        setProgress({ done: i, total: list.length, current: list[i].name ?? short(list[i].pool), currentId: list[i].id });
        const r = await checkOne(list[i]);
        if (r === "rate-limited") break; // the rest wait for the next cycle
      }
    } finally {
      running.current = false;
      setProgress(null);
      setNow(new Date());
      const next = pending.current.shift();
      if (next) void runCycle(next);
    }
  };

  // on open: check unless another tab did within the last minute; then every interval while open
  useEffect(() => {
    const due = (minMs: number) => { const t = Date.parse(load().lastCycleAt ?? ""); return !(Date.now() - t < minMs); };
    if (load().watches.length && due(60_000)) void runCycle();
    const id = window.setInterval(() => {
      setNow(new Date());
      const s = load();
      if (s.watches.length && due(s.settings.intervalMin * 60_000)) void runCycle();
    }, 20_000);
    return () => window.clearInterval(id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* -------- adding -------- */
  const prefill = query.get("add");
  const [fromLink, setFromLink] = useState(!!prefill);
  /** the form stays where the visit found it, so adding does not make it jump below the Ask panel */
  const [formFirst] = useState(!!prefill);
  const [form, setForm] = useState(() => ({
    pool: prefill ?? "", name: query.get("name") ?? "", sell: query.get("sell") ?? undefined,
    sizeUsd: String(Number(query.get("sizeUsd")) || 2000), epsPct: String(+((Number(query.get("eps")) || 0.05) * 100).toFixed(2)),
    k: String(Math.max(0, Math.min(25, Math.round(Number(query.get("k") ?? 1)) || 0))),
    ref: query.get("ref") === "market" ? "market" : "pool", basis: query.get("basis") === "impact" ? "impact" : "all-in",
  }));
  const [formErr, setFormErr] = useState<string | null>(null);
  // arriving from a pool page's "Watch this sale": the prefilled form is the point, so show it first and focus the k field
  const kInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!fromLink) return;
    kInput.current?.scrollIntoView({ block: "center" });
    kInput.current?.focus({ preventScroll: true });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const addWatch = () => {
    const spec = normaliseSpec({ pool: form.pool, name: form.name || null, sell: form.sell, sizeUsd: Number(form.sizeUsd), eps: Number(form.epsPct) / 100, k: Number(form.k), ref: form.ref as "pool", basis: form.basis as "all-in" });
    if (typeof spec === "string") { setFormErr(spec); return; }
    const w = makeWatch(spec, new Date());
    const cur = load();
    if (cur.watches.some((x) => x.id === w.id)) { setFormErr("You already watch this exact requirement."); return; }
    if (cur.watches.length >= MAX_WATCHES) { setFormErr(`At most ${MAX_WATCHES} watches: each one is a live analysis, and the server allows a limited number per minute.`); return; }
    setFormErr(null);
    update((s) => ({ ...s, watches: [...s.watches, w] }));
    if (fromLink) { window.history.replaceState(null, "", "#/monitor"); setFromLink(false); }
    void runCycle(w);
    // the new watch is at the end of the list, below the fold: take the reader to it
    window.setTimeout(() => document.getElementById(`watch-${w.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 50);
  };
  const remove = (w: Watch) => update((s) => {
    const drop = <T,>(o: Record<string, T>) => { const c = { ...o }; delete c[w.id]; return c; };
    return { ...s, watches: s.watches.filter((x) => x.id !== w.id), reads: drop(s.reads), errors: drop(s.errors), alertState: drop(s.alertState) };
  });
  const setInterval_ = (m: number) => update((s) => ({ ...s, settings: { ...s.settings, intervalMin: m, staleAfterMs: staleAfterFor(m) } }));

  const askNotify = async () => {
    if (typeof Notification === "undefined") return;
    try { await Notification.requestPermission(); } catch { /* older Safari: callback form only */ }
    setNotify(notifyState());
  };

  const st = store.settings;
  const addCard = (
    <section className="mon-card mon-add" aria-labelledby="mon-add-h">
      <h2 id="mon-add-h">{fromLink ? "Watch this sale" : "Add a watch"}</h2>
      {fromLink && <p className="note">From the pool page{form.name ? <> of <b>{form.name}</b></> : null}. Choose how many LP withdrawals the sale must survive, then press <b>Add watch</b>.</p>}
      <div className="mon-form">
        <label className="field mon-pool">Meteora DLMM pool address<input value={form.pool} onChange={(e) => setForm({ ...form, pool: e.target.value.trim(), name: "", sell: undefined })} placeholder="Pool address" spellCheck={false} /></label>
        <label className="field">Sale size (USD)<input type="number" {...SIZE_INPUT} value={form.sizeUsd} onChange={(e) => setForm({ ...form, sizeUsd: e.target.value })} /></label>
        <label className="field">Max average discount (%)<input type="number" {...EPS_INPUT} value={form.epsPct} onChange={(e) => setForm({ ...form, epsPct: e.target.value })} /></label>
        <label className="field" title="How many LP wallets may withdraw while the sale must still fit">LP withdrawals to survive<input ref={kInput} type="number" min={0} max={25} step={1} value={form.k} onChange={(e) => setForm({ ...form, k: e.target.value })} /></label>
        <button onClick={addWatch}>Add watch</button>
      </div>
      {formErr && <p className="mon-err" role="alert">{formErr}</p>}
      <p className="note"><b>Met</b> means no group of that many LP wallets can stop the sale by withdrawing (its Exit Quorum is larger). 0 asks only that the sale fits now.</p>
    </section>
  );
  return (
    <div className="stack monitor">
      <div className="crumbs"><a href="#/">TailDrop</a><span aria-hidden>›</span><span className="here">Exit Monitor</span></div>
      <div className="mon-head">
        <h1>Exit Monitor</h1>
        <p className="mon-lede">Watch an execution requirement, not a price: <b>sell this much, within this discount, even after a chosen number of LP wallets withdraw</b>. Each watch shows whether it holds now, by how much, and who it depends on, and can tell you when that changes.</p>
        <p className="mon-scope" role="note">
          Checks run only while this page is open in your browser: when it opens, then every {st.intervalMin} min. Watches are stored in this browser only, with no account.
          Every status is a modelled worst case on the latest Solana read of the pool, not a forecast of what LPs will do.
        </p>
      </div>

      {formFirst && addCard}
      <AskPanel />

      {!formFirst && addCard}

      <section className="mon-card mon-controls" aria-label="Monitor settings">
        <div className="mon-ctl">
          <NotifyButton state={notify} onAsk={askNotify} />
          <label className="field inline">Check every
            <select value={st.intervalMin} onChange={(e) => setInterval_(Number(e.target.value))}>
              {[2, 5, 15, 30].map((m) => <option key={m} value={m}>{m} min</option>)}
            </select>
          </label>
          <label className="field inline">Alert when stressed depth falls
            <select value={st.depthDropPct} onChange={(e) => update((s) => ({ ...s, settings: { ...s.settings, depthDropPct: Number(e.target.value) } }))}>
              {[0.1, 0.25, 0.5].map((x) => <option key={x} value={x}>{x * 100} % or more</option>)}
            </select>
          </label>
          <label className="field inline">Warn about lock releases within
            <select value={st.lockHorizonHours} onChange={(e) => update((s) => ({ ...s, settings: { ...s.settings, lockHorizonHours: Number(e.target.value) } }))}>
              {[6, 24, 72, 168].map((h) => <option key={h} value={h}>{h < 48 ? `${h} h` : `${h / 24} days`}</option>)}
            </select>
          </label>
          <button className="ghost" disabled={!!progress || !store.watches.length} onClick={() => void runCycle()}>Check all now</button>
        </div>
        <p className="note">
          {progress ? <><span className="spinner" /> Checking {progress.done + 1} of {progress.total}: {progress.current}…</>
            : store.lastCycleAt ? <>Last full check {utc(store.lastCycleAt)}. A read older than {minutes(st.staleAfterMs)} is stale: its status shows as unknown and it raises no alert.</>
              : "No full check has run yet: new watches are checked once when added."}
          {" "}Alerts: requirement breached or met again, Exit Quorum falling, stressed depth falling by the amount above, the critical wallet changing, and a lock that lowers Q releasing within the window. The same alert is not repeated within {minutes(st.cooldownMs)}.
        </p>
      </section>

      <section aria-labelledby="mon-watches-h">
        <h2 id="mon-watches-h" className="mon-h2">Watches <span className="faint">{store.watches.length} of {MAX_WATCHES}</span></h2>
        {store.watches.length === 0
          ? <p className="note mon-empty">No watches yet. Open a pool and press <b>Watch this sale</b>, or paste a pool address above.</p>
          : <div className="mon-list">{store.watches.map((w) => (
            <WatchCard key={w.id} w={w} r={store.reads[w.id]} err={store.errors[w.id]?.message ?? null} now={now} store={store}
              busy={progress?.currentId === w.id} onCheck={() => void runCycle(w)} onRemove={() => remove(w)} />
          ))}</div>}
      </section>

      {store.log.length > 0 && (
        <section aria-labelledby="mon-log-h">
          <div className="mon-h2-row">
            <h2 id="mon-log-h" className="mon-h2">Recent alerts</h2>
            <button className="small ghost" onClick={() => update((s) => ({ ...s, log: [] }))}>Clear</button>
          </div>
          <ul className="mon-log">
            {store.log.slice(0, 20).map((a) => (
              <li key={`${a.key}@${a.at}`} className={a.severity}>
                <span className="mon-log-at">{utc(a.at)}</span>
                <b>{a.title}</b>
                <span className="muted">{a.body}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

    </div>
  );
}

function NotifyButton({ state, onAsk }: { state: NotifyState; onAsk: () => void }) {
  if (state === "unsupported") return <span className="pill">Browser notifications are not available here</span>;
  if (state === "granted") return <span className="pill on">Browser notifications on</span>;
  if (state === "denied") return <span className="pill" title="Allow notifications for this site in your browser's site settings, then reload.">Notifications blocked in browser settings</span>;
  return <button className="btn" onClick={onAsk} title="Your browser will ask for permission. Alerts still appear on this page without it.">Enable browser notifications</button>;
}

function WatchCard({ w, r, err, now, store, busy, onCheck, onRemove }: { w: Watch; r?: WatchRead; err: string | null; now: Date; store: MonitorStore; busy: boolean; onCheck: () => void; onRemove: () => void }) {
  const s = statusOf(w, r, now, store.settings, err);
  const label = s.verdict === "met" ? "Met" : s.verdict === "breached" ? "Breached" : "Unknown";
  const name = r?.name ?? w.name ?? short(w.pool, 6);
  const cost = r ? costRealism(r, w.k, w.sizeUsd) : null;
  const nextLock = r?.locks.find((l) => l.atSec * 1000 > now.getTime()) ?? null;
  const q = r?.quorum;
  return (
    <article id={`watch-${w.id}`} className={`mon-watch ${s.verdict}${s.stale ? " stale" : ""}`} aria-label={`${name}: ${label}`}>
      <div className="mw-head">
        <span className={`mw-verdict ${s.verdict}`}>{label}</span>
        <h3><a href={watchHref(w)} title="Open the pool page with this scenario">{name}</a></h3>
        <span className="spacer" />
        <button className="small ghost" onClick={onCheck} disabled={busy} aria-label={busy ? `Checking ${name}` : `Check ${name} now`}>{busy ? "Checking…" : "Check now"}</button>
        <button className="small ghost" onClick={onRemove} aria-label={`Stop watching ${name}`}>Remove</button>
      </div>
      <p className="mw-req">{requirementText(w, r?.soldSymbol)}.</p>
      {s.reason && <p className={`mw-warn${s.stale ? " stale" : ""}`} role="status">{s.reason}</p>}
      {r && (
        <>
          <div className="mw-stats">
            <Stat label="Exit Quorum" value={quorumText(q)} sub={q === null ? "no set of withdrawals breaks it" : `${q} wallet${q === 1 ? "" : "s"} can break the sale; needs more than ${w.k}`} />
            <Stat label="Margin" value={signedPct(r.margin)} sub={`stressed depth vs the ${usd(w.sizeUsd)} sale`} />
            <Stat label={`Depth after the worst ${w.k}`} value={usd(r.stressedDepthUsd)} sub={`with every LP present: ${usd(r.baselineDepthUsd)}`} />
            <Stat label="Critical wallet" value={r.criticalWallet ? short(r.criticalWallet) : "—"} sub={(r.criticalTies?.length ?? 0) > 1 ? `its withdrawal alone hurts this sale most (tied with ${r.criticalTies!.length - 1} other${r.criticalTies!.length === 2 ? "" : "s"})` : "its withdrawal alone hurts this sale most"} title={(r.criticalTies?.length ?? 0) > 1 ? r.criticalTies!.join(", ") : r.criticalWallet ?? undefined} />
            <Stat label="Next lock release" value={nextLock ? utc(new Date(nextLock.atSec * 1000).toISOString()).replace(/:\d\d UTC$/, " UTC") : "none"} sub={nextLock ? `Q would be ${quorumText(nextLock.quorum)} after it${nextLock.approximate ? " (time from slots)" : ""}` : "no locked position releases after this read"} />
          </div>
          {cost && (
            <div className="mw-cost">
              <b>Cost realism.</b> A fixed {pct(cost.fixed, 2)} per sale ({cost.basis === "all-in" ? "50 bps slippage + 25 bps fee" : "50 bps slippage"}, a common backtest assumption) against this pool's modelled average discount for {usd(w.sizeUsd)}:
              <ul>
                <li>now: {legText(cost.now, cost.fixed, w.sizeUsd)}</li>
                {w.k > 0 && <li>after the worst {w.k} withdrawal{w.k === 1 ? "" : "s"}: {legText(cost.afterK, cost.fixed, w.sizeUsd)}</li>}
              </ul>
            </div>
          )}
          <p className="mw-source">
            Read from Solana {utc(r.fetchedAt)}{r.slot ? <>, slot {r.slot.toLocaleString()}</> : null} ({minutes(now.getTime() - Date.parse(r.fetchedAt))} ago) by the TailDrop API, with CoinGecko prices; received {utc(r.checkedAt)}. Model only: the Meteora SDK cross-check runs on the pool page.
          </p>
        </>
      )}
    </article>
  );
}

function Stat({ label, value, sub, title }: { label: string; value: string; sub: string; title?: string }) {
  return (
    <div className="mw-stat" title={title}>
      <div className="stat-label">{label}</div>
      <div className="mw-value">{value}</div>
      <div className="stat-sub">{sub}</div>
    </div>
  );
}

/* ---------------- Ask the panel ---------------- */

function AskPanel() {
  const [text, setText] = useState(EXAMPLES[0]);
  const [panel, setPanel] = useState<PanelLatest | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.panelLatest().then(setPanel).catch((e) => setErr((e as Error).message)); }, []);
  const parsed = useMemo(() => parseScenario(text, panel ? { sizeUsd: panel.sizeUsd, eps: panel.eps } : undefined), [text, panel]);
  const ans = useMemo(() => (panel ? answerFromPanel(parsed, panel) : null), [parsed, panel]);
  const [showAll, setShowAll] = useState(false);
  // a recorded panel over 24 h old carries no CoinGecko reserves (src/cg-retention.ts): a reserve filter would empty every answer
  const reserveWithheld = !!panel?.reserveWithheld && !panel.pools.some((p) => (p.reserveUsd ?? 0) > 0);
  const hasReserveFilter = (x: { reserveMin: number | null; reserveMax: number | null }) => x.reserveMin !== null || x.reserveMax !== null;
  const examples = reserveWithheld ? EXAMPLES.filter((x) => !hasReserveFilter(parseScenario(x))) : EXAMPLES;
  const live = (m: PanelMatch) => `#/pool/${m.row.pool}?sizeUsd=${parsed.sizeUsd}&eps=${parsed.eps}`;
  const panelScenario = panel ? `${usd(panel.sizeUsd)} / ${pct(panel.eps, 0)}` : "";
  const settledNo = ans ? ans.total - ans.matches.length - ans.undetermined.length - ans.errors - ans.filteredOut : 0;
  return (
    <section className="mon-card mon-ask" id="ask" aria-labelledby="mon-ask-h">
      <h2 id="mon-ask-h">Ask the panel</h2>
      <p className="note">Describe a sale in plain words and get the matching pools from the 191-pool panel. No AI guessing: it shows how it read each phrase and which words it skipped.</p>
      <form className="mon-ask-form" onSubmit={(e) => e.preventDefault()}>
        <input aria-label="Describe a sale scenario" value={text} onChange={(e) => setText(e.target.value)} placeholder="sell $5k within 3% surviving 2 withdrawals" />
      </form>
      <div className="mon-examples">{examples.map((x) => <button key={x} type="button" onClick={() => setText(x)}>{x}</button>)}</div>

      <div className="mon-read" aria-live="polite">
        <div className="mon-read-row"><span className="mon-read-k">Read as</span>
          <span>{parsed.understood.length ? parsed.understood.map((u, i) => (
            <span key={i} className="mon-token used" title={u.meaning}>
              <q>{u.text}</q> → {u.reading && <b className="mon-reading">{u.reading}:</b>} {u.meaning}
              {u.alt && <button type="button" className="mon-alt" onClick={() => setText(u.alt!.input)} title={u.alt.input}>{u.alt.label}</button>}
            </span>
          )) : <span className="faint">nothing recognised</span>}</span>
        </div>
        {parsed.notRead && <div className="mon-read-row"><span className="mon-read-k">Not read</span><span><span className="mon-token ignored">{parsed.notRead}</span></span></div>}
        {parsed.defaults.length > 0 && <div className="mon-read-row"><span className="mon-read-k">Assumed</span><span>{parsed.defaults.map((d, i) => <span key={i} className="mon-token">{d}</span>)}</span></div>}
        {parsed.ignored.length > 0 && <div className="mon-read-row"><span className="mon-read-k">Ignored</span><span>{parsed.ignored.map((d, i) => <span key={i} className="mon-token ignored">{d}</span>)} <span className="faint">not understood, so they change nothing</span></span></div>}
        {parsed.filler.length > 0 && <div className="mon-read-row"><span className="mon-read-k">Skipped</span><span className="faint">{parsed.filler.join(", ")}</span></div>}
        {parsed.warnings.map((w, i) => <p key={i} className="mon-err">{w}</p>)}
        <p className="mon-query"><b>Query:</b> sell {usd(parsed.sizeUsd)} within {pct(parsed.eps, 2)} average discount, and it {modeText(parsed.mode)}
          {parsed.reserveMin !== null && <>; reserve ≥ {usd(parsed.reserveMin)}</>}{parsed.reserveMax !== null && <>; reserve ≤ {usd(parsed.reserveMax)}</>}
          {parsed.lpMin !== null && <>; ≥ {parsed.lpMin} LPs</>}{parsed.lpMax !== null && <>; ≤ {parsed.lpMax} LPs</>}{parsed.quote && <>; quoted in {parsed.quote}</>}.</p>
      </div>

      {err && <p className="mon-err">Could not load the panel: {err}</p>}
      {reserveWithheld && hasReserveFilter(parsed) && (
        <p className="mon-err" role="status" title={panel?.reserveWithheld}>This panel's CoinGecko reserves are more than 24 h old, so they are withheld under CoinGecko's API terms and a liquidity condition cannot be checked: every pool falls outside it. Remove the liquidity condition, or open a pool live for its current reserve.</p>
      )}
      {panel && ans && (
        <>
          <p className="note mon-panel-scope">
            Panel: {panel.pools.length} pools from the collector cycle of {utc(panel.cycle)}, one scenario each ({usd(panel.sizeUsd)} within {pct(panel.eps, 0)}). Not live.{" "}
            {ans.panelScenario
              ? "This is the panel's own scenario, so every answer below is exact for that read."
              : "Your scenario differs from the panel's, so the panel settles only what its numbers bound (depth grows with the discount and shrinks with each withdrawal). The rest requires a live scan: open the pool to read it now."}
          </p>
          <div className="mon-counts">
            <span><b>{ans.matches.length}</b> match</span>
            {!ans.panelScenario && <span><b>{ans.undetermined.length}</b> require a live scan</span>}
            <span><b>{settledNo}</b> do not match</span>
            {ans.filteredOut > 0 && <span><b>{ans.filteredOut}</b> outside the filters</span>}
            {ans.errors > 0 && <span><b>{ans.errors}</b> had no read in this cycle</span>}
          </div>
          {ans.matches.length > 0 && <PanelTable rows={showAll ? ans.matches : ans.matches.slice(0, 15)} live={live} kind="match" scenario={panelScenario} reserve={!reserveWithheld} />}
          {ans.matches.length > 15 && <button className="small ghost" onClick={() => setShowAll(!showAll)}>{showAll ? "Show fewer" : `Show all ${ans.matches.length}`}</button>}
          {ans.undetermined.length > 0 && (
            <details className="mon-undet">
              <summary>{ans.undetermined.length} pools the panel cannot settle for this scenario</summary>
              <PanelTable rows={ans.undetermined.slice(0, 50)} live={live} kind="undetermined" scenario={panelScenario} reserve={!reserveWithheld} />
              {ans.undetermined.length > 50 && <p className="note">First 50{reserveWithheld ? "" : " by reported reserve"}.</p>}
            </details>
          )}
        </>
      )}
    </section>
  );
}

/** scenario: the panel's own sale (its Q column is for that sale, whatever the query asks); reserve: false when CoinGecko's reserves are withheld */
function PanelTable({ rows, live, kind, scenario, reserve }: { rows: PanelMatch[]; live: (m: PanelMatch) => string; kind: "match" | "undetermined"; scenario: string; reserve: boolean }) {
  return (
    <div className="table-card"><div className="table-wrap">
      <table className="mon-table">
        <thead><tr><th>Pool</th>{reserve && <th className="r" title="Pool reserve as CoinGecko reported it in the panel's cycle">CoinGecko reserve</th>}<th className="r">Q at {scenario}</th><th className="r" title="Largest sale within the discount with every LP present">Sellable now</th><th className="r" title="Largest sale within the discount after the worst single LP wallet withdraws">After worst 1 withdrawal</th><th className="r">LP wallets</th><th /></tr></thead>
        <tbody>{rows.map((m) => (
          <tr key={m.row.pool}>
            <td>{m.row.name}</td>
            {reserve && <td className="r">{usd(m.row.reserveUsd)}</td>}
            <td className="r"><b>{quorumText(m.row.q)}</b></td>
            <td className="r">{usd(m.row.depthUsd)}</td>
            <td className="r">{usd(m.row.worst1Usd)}</td>
            <td className="r">{m.row.controllers ?? "—"}</td>
            <td className="r"><a className="link-pill" href={live(m)} title="Read this pool from Solana now, with your scenario">{kind === "match" ? "Open live" : "Scan live"}</a></td>
          </tr>
        ))}</tbody>
      </table>
    </div></div>
  );
}
