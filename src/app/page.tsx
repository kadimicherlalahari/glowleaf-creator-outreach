"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Data = any;

const POLL_MS = 5000;
const FINAL = ["CONFIRMED", "DECLINED", "NO_RESPONSE"];

const STATUS_STYLE: Record<string, string> = {
  CONFIRMED: "bg-emerald-100 text-emerald-800 ring-emerald-200",
  DECLINED: "bg-rose-100 text-rose-800 ring-rose-200",
  NO_RESPONSE: "bg-stone-200 text-stone-700 ring-stone-300",
  ESCALATED: "bg-amber-100 text-amber-800 ring-amber-200",
  NEGOTIATING: "bg-sky-100 text-sky-800 ring-sky-200",
  INVITED: "bg-indigo-100 text-indigo-800 ring-indigo-200",
  PENDING: "bg-stone-100 text-stone-600 ring-stone-200",
  SENT: "bg-emerald-50 text-emerald-700 ring-emerald-100",
  QUEUED: "bg-stone-100 text-stone-600 ring-stone-200",
  SENDING: "bg-stone-100 text-stone-600 ring-stone-200",
  FAILED: "bg-rose-100 text-rose-800 ring-rose-200",
  PROCESSED: "bg-sky-50 text-sky-700 ring-sky-100",
  RECEIVED: "bg-indigo-50 text-indigo-700 ring-indigo-100",
  DUPLICATE: "bg-stone-100 text-stone-500 ring-stone-200",
  IGNORED: "bg-stone-100 text-stone-500 ring-stone-200",
  CANCELLED: "bg-stone-100 text-stone-500 ring-stone-200",
  ACTIVE: "bg-sky-100 text-sky-800 ring-sky-200",
  REPORTED: "bg-emerald-100 text-emerald-800 ring-emerald-200",
  INVALID: "bg-rose-100 text-rose-800 ring-rose-200",
};
const BAR_COLOR: Record<string, string> = {
  CONFIRMED: "bg-emerald-500", NEGOTIATING: "bg-sky-400", ESCALATED: "bg-amber-400", INVITED: "bg-indigo-300",
  PENDING: "bg-stone-300", DECLINED: "bg-rose-400", NO_RESPONSE: "bg-stone-400",
};
const LABEL: Record<string, string> = { NO_RESPONSE: "No response" };
const label = (s: string) => LABEL[s] ?? s.charAt(0) + s.slice(1).toLowerCase();

const Badge = ({ s }: { s: string }) => (
  <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${STATUS_STYLE[s] ?? "bg-stone-100 text-stone-700 ring-stone-200"}`}>{label(s)}</span>
);

const fmtTime = (t: string) => new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const ago = (t: string | null, now: number) => {
  if (!t) return "never";
  const s = Math.max(0, Math.round((now - new Date(t).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
};
const money = (cur: string, n: any) => (n == null ? "-" : `${cur} ${Math.round(Number(n)).toLocaleString("en-IN")}`);

function useNow(ms = 1000) {
  // Starts at 0 and is set in the browser, so prerendering never reads the clock.
  const [now, setNow] = useState(0);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const t = setInterval(tick, ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** Animates a number from its previous value to the new one. */
function CountUp({ value, format = (n: number) => Math.round(n).toLocaleString("en-IN") }: { value: number; format?: (n: number) => string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = performance.now(), a = from.current, b = value;
    if (a === b) return;
    let raf = 0;
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / 700);
      const v = a + (b - a) * (1 - Math.pow(1 - p, 3));
      setShown(v);
      if (p < 1) raf = requestAnimationFrame(step);
      else from.current = b;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{format(shown)}</>;
}

function Countdown({ due, now }: { due: string; now: number }) {
  const ms = new Date(due).getTime() - now;
  if (ms <= 0) return <span>sending now</span>;
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000);
  return <span className="tabular-nums">{h ? `${h}h ` : ""}{m}m {String(s).padStart(2, "0")}s</span>;
}

function Confetti({ burst }: { burst: number }) {
  const pieces = useMemo(() => {
    if (!burst) return [];
    const colors = ["#2f6b4f", "#7fb58f", "#f2b880", "#e98a74", "#f5d76e", "#9cc9e4"];
    return Array.from({ length: 70 }, (_, i) => ({
      left: `${(i * 37 + burst * 13) % 100}%`,
      bg: colors[i % colors.length],
      dx: `${((i * 53) % 120) - 60}px`,
      dur: `${2 + ((i * 7) % 15) / 10}s`,
      delay: `${((i * 11) % 30) / 100}s`,
    }));
  }, [burst]);
  return (
    <div aria-hidden key={burst}>
      {pieces.map((p, i) => (
        <span key={i} className="confetti" style={{ left: p.left, background: p.bg, animationDelay: p.delay, ["--dx" as string]: p.dx, ["--dur" as string]: p.dur }} />
      ))}
    </div>
  );
}

export default function Dashboard() {
  const [data, setData] = useState<Data>(null);
  const [batch, setBatch] = useState<string>("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [burst, setBurst] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const prevDeals = useRef<number | null>(null);
  const now = useNow();

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/dashboard${batch ? `?batch=${batch}` : ""}`, { cache: "no-store" });
      if (!res.ok) throw new Error(await res.text());
      const j = await res.json();
      // Celebrate each newly confirmed deal.
      const deals = j.totals?.deals ?? 0;
      if (prevDeals.current != null && deals > prevDeals.current) {
        setBurst((b) => b + 1);
        const who = j.accepted?.[0];
        setToast(who ? `${who.name} confirmed for ${money(j.currency, who.agreed_fee)}!` : "New deal confirmed!");
        setTimeout(() => setToast(null), 5000);
      }
      prevDeals.current = deals;
      setData(j);
      setFetchedAt(Date.now());
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message.slice(0, 200));
    }
  }, [batch]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, POLL_MS);
    const onVis = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, [load]);

  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-6 text-stone-800 sm:py-8">
      <Confetti burst={burst} />
      {toast && (
        <div className="rise fixed left-1/2 top-4 z-50 -translate-x-1/2 rounded-full bg-emerald-800 px-5 py-2 text-sm font-medium text-white shadow-lg">🎉 {toast}</div>
      )}

      <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="grid h-11 w-11 place-items-center rounded-2xl bg-emerald-800 text-xl text-white shadow-sm">🌿</div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-emerald-950">Glowleaf Creator Outreach</h1>
            <p className="text-sm text-stone-500">Upload a workbook. The assistant invites, negotiates and reports. You step in only when asked.</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className={`flex items-center gap-2 rounded-full px-3 py-1 ring-1 ${loadError ? "bg-rose-50 text-rose-700 ring-rose-200" : "bg-white/70 text-stone-600 ring-stone-200"}`}>
            <span className={`live-dot inline-block h-2 w-2 rounded-full ${loadError ? "text-rose-500 bg-rose-500" : "text-emerald-500 bg-emerald-500"}`} />
            {loadError ? "Connection problem" : <>Live · updated {fetchedAt ? ago(new Date(fetchedAt).toISOString(), now) : "…"}</>}
          </span>
          {data?.gmail?.connected ? (
            <span className="rounded-full bg-white/70 px-3 py-1 text-stone-600 ring-1 ring-stone-200">✉️ Sending as {data.gmail.email}</span>
          ) : (
            <a href="/api/auth/google" className="rounded-full bg-white px-3 py-1 ring-1 ring-stone-300 hover:bg-stone-50">Connect Gmail</a>
          )}
          <RunNow onDone={load} />
        </div>
      </header>

      {loadError && <div className="mb-4 rounded-xl border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800">Could not load dashboard: {loadError}</div>}

      {data && (
        <>
          <ManagerSummary data={data} />
          <div className="mb-6 grid gap-6 lg:grid-cols-5">
            <div className="lg:col-span-3"><ActionPoints data={data} now={now} reload={load} /></div>
            <div className="lg:col-span-2"><ManagerInbox rows={data.inbox} now={now} /></div>
          </div>
        </>
      )}

      <div className="mb-6 grid gap-6 lg:grid-cols-5">
        <div className="lg:col-span-3"><UploadCard onDone={(id) => { setBatch(id ?? ""); load(); }} /></div>
        <div className="lg:col-span-2">{data && <Accepted rows={data.accepted} currency={data.currency} now={now} />}</div>
      </div>

      {data && (
        <>
          {data.invalid && <ValidationErrors invalid={data.invalid} />}
          {data.running.length > 0 && <Running rows={data.running} now={now} onPick={setBatch} selected={data.selected?.id} />}
          {data.selected && (
            <RunDetail data={data} now={now} batch={batch} setBatch={setBatch} />
          )}
          {data.testInbound && data.selected?.status === "ACTIVE" && <TestReply rows={data.invitations} onDone={load} />}
          <Overview data={data} now={now} />
          <div className="grid gap-6 lg:grid-cols-2">
            <Emails rows={data.emails} now={now} />
            <Activity rows={data.events} now={now} />
          </div>
        </>
      )}
      {!data && !loadError && <SkeletonTiles />}
    </main>
  );
}

function SkeletonTiles() {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {Array.from({ length: 8 }).map((_, i) => <div key={i} className="h-24 animate-pulse rounded-2xl bg-white/60" />)}
    </div>
  );
}

function RunNow({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <button disabled={busy} onClick={async () => { setBusy(true); await fetch("/api/run", { method: "POST" }); setBusy(false); onDone(); }}
      className="rounded-full bg-emerald-800 px-4 py-1.5 font-medium text-white shadow-sm transition hover:bg-emerald-900 active:scale-95 disabled:opacity-60">
      {busy ? <span className="inline-flex items-center gap-2"><span className="h-3 w-3 animate-spin rounded-full border-2 border-white/40 border-t-white" />Checking…</span> : "↻ Check inbox now"}
    </button>
  );
}

function Overview({ data, now }: { data: Data; now: number }) {
  const t = data.totals;
  const items: [string, string, React.ReactNode][] = [
    ["🚀", "Runs", <>{t.runs}{t.rejected_files ? ` (+${t.rejected_files} rejected file${t.rejected_files > 1 ? "s" : ""})` : ""}</>],
    ["📣", "Running now", t.running],
    ["📤", "Emails sent", t.emails_sent],
    ["📥", "Replies read by AI", t.replies_read],
    ["⏱️", "Background checks", <>{t.checks} · last {ago(t.last_check, now)}</>],
  ];
  return (
    <section className="mb-6 rounded-2xl border border-white bg-white/60 px-4 py-3 shadow-sm">
      <div className="mb-2 text-xs font-medium uppercase tracking-wide text-stone-500">Behind the scenes</div>
      <div className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
        {items.map(([icon, k, v]) => (
          <div key={k} className="flex items-center gap-2"><span>{icon}</span><span className="text-stone-500">{k}</span><b className="tabular-nums">{v}</b></div>
        ))}
      </div>
    </section>
  );
}

function ManagerSummary({ data }: { data: Data }) {
  const [scope, setScope] = useState<"all" | "run">("all");
  const m = (scope === "run" && data.manager.run) || data.manager.all;
  const cur = data.currency;
  const pct = (n: number) => (m.outreach ? `${Math.round((n / m.outreach) * 100)}% of outreach` : "");
  const cards = [
    { icon: "📨", label: "Outreach done", value: m.outreach, tone: "from-indigo-50 to-white ring-indigo-100", num: "text-indigo-900",
      sub: <>{m.replies} repl{m.replies === 1 ? "y" : "ies"} received</> },
    { icon: "🤝", label: "Confirmed", value: m.confirmed, tone: "from-emerald-50 to-white ring-emerald-100", num: "text-emerald-800",
      sub: <>{money(cur, m.confirmed_value)} committed · {pct(m.confirmed)}</> },
    { icon: "🔄", label: "In progress", value: m.in_progress, tone: "from-sky-50 to-white ring-sky-100", num: "text-sky-800",
      sub: <>{m.negotiating} negotiating · {m.followups} follow-up email{m.followups === 1 ? "" : "s"} sent</> },
    { icon: "🚫", label: "Rejected", value: m.declined, tone: "from-rose-50 to-white ring-rose-100", num: "text-rose-800",
      sub: <>declined · plus {m.no_response} with no response</> },
  ];
  return (
    <section className="mb-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-emerald-950">Your outreach at a glance</h2>
        <div className="flex rounded-full bg-white/80 p-0.5 text-xs ring-1 ring-stone-200">
          {([["all", "All runs"], ["run", "Selected run"]] as const).map(([k, l]) => (
            <button key={k} disabled={k === "run" && !data.manager.run} onClick={() => setScope(k)}
              className={`rounded-full px-3 py-1 transition disabled:opacity-40 ${scope === k ? "bg-emerald-800 text-white" : "text-stone-600"}`}>{l}</button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map((c) => (
          <div key={c.label} className={`rounded-2xl bg-gradient-to-br p-4 shadow-sm ring-1 transition hover:-translate-y-0.5 hover:shadow-md ${c.tone}`}>
            <div className="flex items-center justify-between text-sm font-medium text-stone-600"><span>{c.label}</span><span className="text-xl">{c.icon}</span></div>
            <div className={`mt-1 text-4xl font-semibold tabular-nums ${c.num}`}><CountUp value={Number(c.value) || 0} /></div>
            <div className="mt-1 text-xs text-stone-500">{c.sub}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

function ActionPoints({ data, now, reload }: { data: Data; now: number; reload: () => void }) {
  const esc = data.escalations as any[];
  const todo: React.ReactNode[] = [];
  if (!data.gmail.connected) todo.push(
    <div key="gmail" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm">Gmail is not connected, so nothing can be sent. <a className="font-medium underline" href="/api/auth/google">Connect Gmail</a></div>);
  // Google ends the connection 7 days after it was made while the OAuth app is in Testing mode.
  const gmailLeftH = data.gmail.connected && data.gmail.expiresAt ? (new Date(data.gmail.expiresAt).getTime() - now) / 3600_000 : Infinity;
  if (gmailLeftH < 48) todo.push(
    <div key="gmail-expiry" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm">
      {gmailLeftH > 0
        ? <>Google will end the Gmail connection in about <b>{Math.max(1, Math.round(gmailLeftH))} hour(s)</b> ({new Date(data.gmail.expiresAt).toLocaleString()}). </>
        : <>The Gmail connection is over 7 days old and Google has probably ended it, so emails may stop. </>}
      <a className="font-medium underline" href="/api/auth/google">Reconnect Gmail</a> before your next run.
    </div>);
  if (data.invalid) todo.push(
    <div key="invalid" className="rounded-xl border border-rose-300 bg-rose-50 p-3 text-sm"><b>“{data.invalid.filename}” was rejected</b> with {data.invalid.errors.length} problem(s). No creators were contacted. Fix the file (details below) and upload it again.</div>);
  if (data.failedEmails > 0) todo.push(
    <div key="failed" className="flex items-center justify-between gap-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-sm">
      <span><b>{data.failedEmails} email(s) failed</b> to send after retries.</span>
      <button onClick={async () => { await fetch("/api/retry-failed", { method: "POST" }); reload(); }} className="rounded-full bg-white px-3 py-1 ring-1 ring-rose-300">Retry now</button>
    </div>);
  for (const e of esc) todo.push(<EscalationCard key={`e${e.id}`} e={e} currency={data.currency} reload={reload} />);

  return (
    <section className="h-full rounded-2xl border border-white bg-white/80 p-4 shadow-sm">
      <h2 className="mb-3 flex items-center gap-2 font-semibold">
        🛎️ Your action points
        <span className={`rounded-full px-2 py-0.5 text-xs ${todo.length ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800"}`}>{todo.length || "none"}</span>
      </h2>
      {todo.length ? <div className="space-y-3">{todo}</div> : (
        <div className="rounded-xl bg-emerald-50/70 p-4 text-sm text-emerald-900">
          ✅ Nothing needs you right now. The assistant is handling replies and follow-ups.
          {data.nextReport && <div className="mt-1 text-emerald-800">Next report: “{data.nextReport.filename}” in <b><Countdown due={data.nextReport.report_due_at} now={now} /></b>.</div>}
        </div>
      )}
    </section>
  );
}

const INBOX_KIND: Record<string, [string, string]> = {
  ESCALATION: ["⚠️", "Approval request"],
  VALIDATION: ["📝", "File needs fixing"],
  REPORT: ["📊", "Final report"],
};

function ManagerInbox({ rows, now }: { rows: any[]; now: number }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className="h-full rounded-2xl border border-white bg-white/80 p-4 shadow-sm">
      <h2 className="mb-1 font-semibold">📬 Mails sent to you</h2>
      <p className="mb-3 text-xs text-stone-500">Everything the assistant emailed to managers, so you don&apos;t have to dig through your inbox.</p>
      {!rows.length && <p className="text-sm text-stone-500">No manager emails yet.</p>}
      <ul className="max-h-[420px] space-y-1.5 overflow-y-auto pr-1 text-sm">
        {rows.map((e) => {
          const [icon, kind] = INBOX_KIND[e.kind] ?? ["✉️", e.kind];
          return (
            <li key={e.id} className={`rounded-xl px-2 py-2 ring-1 ${e.needs_action ? "bg-amber-50 ring-amber-200" : "ring-stone-100 hover:bg-stone-50"}`}>
              <button className="w-full text-left" onClick={() => setOpen(open === e.id ? null : e.id)}>
                <div className="flex items-center gap-2">
                  <span>{icon}</span><span className="font-medium">{kind}</span>
                  {e.invite_id && <span className="font-mono text-xs text-stone-500">{e.invite_id}</span>}
                  {e.needs_action ? <span className="rounded-full bg-amber-200 px-2 py-0.5 text-[11px] font-medium text-amber-900">needs your decision</span>
                    : e.status !== "SENT" ? <Badge s={e.status} /> : null}
                  <span className="ml-auto text-xs text-stone-400" title={fmtTime(e.created_at)}>{ago(e.created_at, now)}</span>
                </div>
                <div className="truncate text-xs text-stone-500">to {e.to_email}{e.cc ? `, cc ${e.cc}` : ""} · {e.subject}</div>
              </button>
              {open === e.id && <pre className="rise mt-2 whitespace-pre-wrap rounded-lg bg-white p-3 font-sans text-xs ring-1 ring-stone-100">{e.body}</pre>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Accepted({ rows, currency, now }: { rows: any[]; currency: string; now: number }) {
  return (
    <section className="h-full rounded-2xl border border-emerald-100 bg-gradient-to-br from-emerald-50 to-white p-4 shadow-sm">
      <h2 className="mb-3 flex items-center gap-2 font-semibold text-emerald-950">🎉 Who said yes</h2>
      {!rows.length && <p className="text-sm text-stone-500">No confirmed creators yet. They show up here the moment they accept.</p>}
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.invite_id + r.filename} className="rise flex items-center gap-3 rounded-xl bg-white/80 p-2 ring-1 ring-emerald-100">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-emerald-700 text-sm font-semibold text-white">{String(r.name).slice(0, 1)}</div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{r.name} <span className="font-mono text-xs text-stone-400">{r.invite_id}</span></div>
              <div className="truncate text-xs text-stone-500">{r.campaign} · {ago(r.updated_at, now)}</div>
            </div>
            <div className="text-sm font-semibold tabular-nums text-emerald-800">{money(currency, r.agreed_fee)}</div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function UploadCard({ onDone }: { onDone: (batchId: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [drag, setDrag] = useState(false);
  const [extras, setExtras] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const validEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);

  const addDraft = () => {
    const parts = draft.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (!parts.length) return true;
    const bad = parts.filter((p) => !validEmail(p));
    if (bad.length) { setMsg({ ok: false, text: `"${bad[0]}" is not a valid email address.` }); return false; }
    setExtras((x) => [...new Set([...x, ...parts])]);
    setDraft("");
    setMsg(null);
    return true;
  };

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!file) { setMsg({ ok: false, text: "Choose or drop an Excel file first." }); return; }
    if (!addDraft()) return;
    const all = [...new Set([...extras, ...draft.split(/[\s,;]+/).filter(validEmail)])];
    setBusy(true);
    setMsg(null);
    const fd = new FormData();
    fd.set("file", file);
    fd.set("extra_emails", all.join(","));
    try {
      const res = await fetch("/api/upload", { method: "POST", body: fd });
      const j = await res.json();
      if (j.ok) {
        setMsg({ ok: true, text: `✅ Validated! ${j.invitations} invitation(s) are going out now. Each manager gets their report at the end of the 2-hour run.` });
        setFile(null);
        setExtras([]);
      } else {
        setMsg({ ok: false, text: `The file has ${j.errors.length} problem(s), listed below. ${j.batchId ? "The manager(s) were emailed to correct it. " : ""}No creators were contacted.` });
      }
      onDone(j.ok ? j.batchId : null);
    } catch {
      setMsg({ ok: false, text: "Upload failed. Please try again." });
    }
    setBusy(false);
  }

  return (
    <section className="h-full rounded-2xl border border-white bg-white/80 p-5 shadow-sm">
      <h2 className="mb-1 font-semibold">Start a new run</h2>
      <p className="mb-4 text-sm text-stone-500">Workbook with sheets <b>Creators</b> and <b>Invitations</b>. Every <code className="rounded bg-stone-100 px-1">manager_email</code> in the file gets the final report for their campaigns automatically.</p>
      <form onSubmit={submit} className="space-y-4">
        <div
          role="button" tabIndex={0}
          onClick={() => inputRef.current?.click()}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && inputRef.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files?.[0]; if (f) setFile(f); }}
          className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-6 text-center transition ${drag ? "scale-[1.01] border-emerald-500 bg-emerald-50" : file ? "border-emerald-300 bg-emerald-50/60" : "border-stone-300 bg-stone-50/60 hover:border-emerald-400 hover:bg-emerald-50/40"}`}>
          <div className="text-3xl">{file ? "📗" : "📄"}</div>
          {file ? (
            <div className="mt-1 text-sm"><b>{file.name}</b> <span className="text-stone-500">({Math.ceil(file.size / 1024)} KB)</span> <span className="text-emerald-700 underline">change</span></div>
          ) : (
            <div className="mt-1 text-sm text-stone-600"><b>Drop your .xlsx here</b> or click to choose</div>
          )}
          <input ref={inputRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </div>

        <div>
          <label htmlFor="extra" className="mb-1 block text-sm text-stone-600">Extra report recipients <span className="text-stone-400">(optional: they get the full report for all campaigns)</span></label>
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-2 py-1.5 focus-within:ring-2 focus-within:ring-emerald-300">
            {extras.map((x) => (
              <span key={x} className="flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-900">
                {x}<button type="button" aria-label={`Remove ${x}`} onClick={() => setExtras(extras.filter((y) => y !== x))} className="text-emerald-700 hover:text-rose-600">×</button>
              </span>
            ))}
            <input id="extra" value={draft} onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (["Enter", ",", " "].includes(e.key)) { e.preventDefault(); addDraft(); } else if (e.key === "Backspace" && !draft && extras.length) setExtras(extras.slice(0, -1)); }}
              onBlur={() => draft && addDraft()}
              placeholder={extras.length ? "add another…" : "e.g. owner@glowleaf.com (press Enter)"}
              className="min-w-48 flex-1 bg-transparent px-1 py-0.5 text-sm outline-none" />
          </div>
        </div>

        <button disabled={busy} className="w-full rounded-xl bg-emerald-800 px-4 py-2.5 font-medium text-white shadow-sm transition hover:bg-emerald-900 active:scale-[.99] disabled:opacity-60">
          {busy ? "Validating…" : "Validate & start outreach →"}
        </button>
      </form>
      {msg && <p className={`rise mt-3 text-sm ${msg.ok ? "text-emerald-700" : "text-rose-700"}`}>{msg.text}</p>}
    </section>
  );
}

function ValidationErrors({ invalid }: { invalid: any }) {
  return (
    <section className="mb-6 rounded-2xl border border-rose-300 bg-rose-50 p-4">
      <h2 className="font-semibold text-rose-900">“{invalid.filename}” failed validation ({invalid.errors.length} problem(s))</h2>
      <p className="mb-2 text-sm text-rose-800">No creators were contacted. The manager(s) in the file were emailed to send a corrected file. Upload the corrected file above.</p>
      <div className="max-h-64 overflow-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-rose-900"><tr><th className="py-1 pr-3">Sheet</th><th className="pr-3">Row</th><th className="pr-3">Column</th><th>Problem</th></tr></thead>
          <tbody>
            {invalid.errors.map((e: any, i: number) => (
              <tr key={i} className="border-t border-rose-200"><td className="py-1 pr-3">{e.sheet}</td><td className="pr-3">{e.row ?? ""}</td><td className="pr-3">{e.column ?? ""}</td><td>{e.message}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function EscalationCard({ e, currency, reload }: { e: any; currency: string; reload: () => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const decide = async (decision: "APPROVE" | "REJECT") => {
    setBusy(true);
    const res = await fetch(`/api/escalations/${e.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision, note }) });
    const j = await res.json();
    setBusy(false);
    if (!j.ok) setErr(j.error);
    reload();
  };
  return (
    <div className="rise rounded-2xl border border-amber-300 bg-gradient-to-r from-amber-50 to-white p-4 text-sm shadow-sm">
      <div className="mb-1 font-medium">{e.invite_id} · {e.name} &lt;{e.email}&gt; · current offer {money(currency, e.current_offer)}</div>
      <div className="mb-1 text-xs text-stone-500">{e.campaign} · manager {e.manager_email}</div>
      <div className="mb-2 font-medium text-amber-900">{e.reason}</div>
      <blockquote className="mb-3 whitespace-pre-wrap border-l-2 border-amber-300 pl-2 text-stone-700">{e.creator_message}</blockquote>
      <div className="flex flex-wrap items-center gap-2">
        <input value={note} onChange={(ev) => setNote(ev.target.value)} placeholder="Optional note for the creator"
          className="min-w-64 flex-1 rounded-lg border border-stone-300 bg-white px-2 py-1.5" />
        <button disabled={busy} onClick={() => decide("APPROVE")} className="rounded-lg bg-emerald-700 px-4 py-1.5 text-white transition hover:bg-emerald-800 active:scale-95 disabled:opacity-50">✓ Approve</button>
        <button disabled={busy} onClick={() => decide("REJECT")} className="rounded-lg bg-rose-700 px-4 py-1.5 text-white transition hover:bg-rose-800 active:scale-95 disabled:opacity-50">✕ Reject</button>
      </div>
      {err && <p className="mt-1 text-rose-700">{err}</p>}
    </div>
  );
}

function Ring({ pct, size = 52 }: { pct: number; size?: number }) {
  const r = size / 2 - 5, c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} className="-rotate-90" aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#e7e5e4" strokeWidth="6" />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#2f6b4f" strokeWidth="6" strokeLinecap="round"
        strokeDasharray={c} strokeDashoffset={c * (1 - pct)} style={{ transition: "stroke-dashoffset .8s ease" }} />
    </svg>
  );
}

function Running({ rows, now, onPick, selected }: { rows: any[]; now: number; onPick: (id: string) => void; selected?: string }) {
  return (
    <section className="mb-6">
      <h2 className="mb-3 flex items-center gap-2 font-semibold"><span className="live-dot inline-block h-2 w-2 rounded-full bg-sky-500 text-sky-500" /> Campaigns running now</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map((b) => {
          const pct = b.total ? b.done / b.total : 0;
          return (
            <button key={b.id} onClick={() => onPick(b.id)}
              className={`flex items-center gap-3 rounded-2xl border bg-white/80 p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md ${selected === b.id ? "border-emerald-400 ring-2 ring-emerald-200" : "border-white"}`}>
              <div className="relative">
                <Ring pct={pct} />
                <span className="absolute inset-0 grid place-items-center text-xs font-semibold">{Math.round(pct * 100)}%</span>
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{(b.campaigns ?? []).join(", ")}</div>
                <div className="truncate text-xs text-stone-500">{b.filename}</div>
                <div className="mt-1 text-xs text-stone-600">{b.done}/{b.total} settled · {b.confirmed} confirmed · report in <Countdown due={b.report_due_at} now={now} /></div>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function RunDetail({ data, now, batch, setBatch }: { data: Data; now: number; batch: string; setBatch: (id: string) => void }) {
  const sel = data.selected;
  const rows: any[] = data.invitations;
  const p = data.progress ?? {};
  const total = rows.length;
  const settled = rows.filter((r) => FINAL.includes(r.status)).length;
  const counts = rows.reduce((a: Record<string, number>, r) => ((a[r.status] = (a[r.status] ?? 0) + 1), a), {});
  const [filter, setFilter] = useState<string | null>(null);
  const shown = filter ? rows.filter((r) => r.status === filter) : rows;

  // Where the run is right now.
  const reported = sel.status === "REPORTED";
  const steps = [
    { name: "Validated", hint: "file checked" },
    { name: "Invites sent", hint: `${p.invited ?? 0}/${total}` },
    { name: "Negotiating", hint: `${p.replied ?? 0} replied` },
    { name: "Waiting for 2h mark", hint: reported ? "done" : sel.report_due_at ? "report scheduled" : "" },
    { name: "Report sent", hint: reported ? `to ${data.managers.length} manager(s)` : "" },
  ];
  const current = reported ? 5 : (p.invited ?? 0) < total ? 1 : settled < total ? 2 : 3;
  const runStart = new Date(sel.created_at).getTime();
  const runEnd = sel.report_due_at ? new Date(sel.report_due_at).getTime() : runStart;
  const timePct = reported ? 1 : Math.min(1, Math.max(0, (now - runStart) / Math.max(1, runEnd - runStart)));

  return (
    <section className="mb-6 rounded-2xl border border-white bg-white/80 p-5 shadow-sm">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="font-semibold">Run details</h2>
        <select aria-label="Choose run" value={batch || sel.id} onChange={(e) => setBatch(e.target.value)}
          className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-sm">
          {data.batches.map((b: any) => (
            <option key={b.id} value={b.id}>{b.filename} · {fmtTime(b.created_at)} · {b.status}</option>
          ))}
        </select>
        <Badge s={sel.status} />
        <span className="text-sm text-stone-600">
          {sel.status === "ACTIVE" && sel.report_due_at && <>Report in <b><Countdown due={sel.report_due_at} now={now} /></b></>}
          {sel.reported_at && <>Report sent {fmtTime(sel.reported_at)}</>}
        </span>
      </div>

      {/* Stage tracker */}
      <ol className="mb-5 grid grid-cols-5 gap-1">
        {steps.map((s, i) => {
          const done = i < current, active = i === current;
          return (
            <li key={s.name} className="min-w-0">
              <div className={`mb-2 h-1.5 rounded-full ${done ? "bg-emerald-600" : active ? "bg-gradient-to-r from-emerald-600 to-stone-200" : "bg-stone-200"}`} />
              <div className="flex items-center gap-1.5">
                <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full text-[10px] font-bold ${done ? "bg-emerald-600 text-white" : active ? "live-dot bg-sky-500 text-white" : "bg-stone-200 text-stone-500"}`}>{done ? "✓" : i + 1}</span>
                <span className={`truncate text-xs font-medium sm:text-sm ${active ? "text-sky-800" : done ? "text-stone-800" : "text-stone-400"}`}>{s.name}</span>
              </div>
              <div className="ml-6 truncate text-[11px] text-stone-500">{s.hint}</div>
            </li>
          );
        })}
      </ol>

      <div className="mb-5 grid gap-4 md:grid-cols-3">
        <div className="rounded-xl bg-stone-50 p-3">
          <div className="mb-1 flex justify-between text-xs text-stone-500"><span>Time used of the run window</span><span>{Math.round(timePct * 100)}%</span></div>
          <div className="h-2 overflow-hidden rounded-full bg-stone-200"><div className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-amber-400 transition-all duration-1000" style={{ width: `${timePct * 100}%` }} /></div>
          <div className="mt-2 text-xs text-stone-500">Reports go to: {data.managers.join(", ") || "-"}{sel.owner_email ? <> + {sel.owner_email}</> : null}</div>
        </div>
        <div className="rounded-xl bg-stone-50 p-3">
          <div className="mb-2 text-xs text-stone-500">Funnel</div>
          {[["Invited", p.invited], ["Replied", p.replied], ["Reminded", p.reminded], ["Confirmed", counts.CONFIRMED ?? 0]].map(([k, v]) => (
            <div key={k as string} className="mb-1 flex items-center gap-2 text-xs">
              <span className="w-16 text-stone-600">{k}</span>
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-stone-200"><div className="h-full rounded-full bg-emerald-600 transition-all duration-700" style={{ width: `${total ? ((Number(v) || 0) / total) * 100 : 0}%` }} /></div>
              <span className="w-6 text-right tabular-nums">{Number(v) || 0}</span>
            </div>
          ))}
        </div>
        <div className="rounded-xl bg-stone-50 p-3">
          <div className="mb-2 text-xs text-stone-500">Committed in this run</div>
          <div className="text-2xl font-semibold tabular-nums text-emerald-800"><CountUp value={Number(p.committed) || 0} format={(n) => money(data.currency, n)} /></div>
          <div className="text-xs text-stone-500">{counts.CONFIRMED ?? 0} of {total} creators confirmed · {settled} settled</div>
        </div>
      </div>

      {/* Status bar doubles as a filter */}
      <div className="mb-2 flex h-3 overflow-hidden rounded-full bg-stone-100">
        {Object.entries(counts).map(([s, n]) => (
          <button key={s} title={`${label(s)}: ${n}`} onClick={() => setFilter(filter === s ? null : s)}
            className={`${BAR_COLOR[s] ?? "bg-stone-300"} h-full transition-all duration-700 hover:opacity-80 ${filter && filter !== s ? "opacity-30" : ""}`} style={{ width: `${(n / Math.max(1, total)) * 100}%` }} />
        ))}
      </div>
      <div className="mb-3 flex flex-wrap gap-1.5 text-xs">
        <button onClick={() => setFilter(null)} className={`rounded-full px-2.5 py-1 ring-1 ${!filter ? "bg-stone-800 text-white ring-stone-800" : "bg-white ring-stone-200 hover:bg-stone-50"}`}>All {total}</button>
        {Object.entries(counts).map(([s, n]) => (
          <button key={s} onClick={() => setFilter(filter === s ? null : s)}
            className={`rounded-full px-2.5 py-1 ring-1 transition ${filter === s ? "bg-stone-800 text-white ring-stone-800" : "bg-white ring-stone-200 hover:bg-stone-50"}`}>{label(s)} {n}</button>
        ))}
      </div>

      <Invitations rows={shown} currency={data.currency} now={now} />
    </section>
  );
}

function Track({ r }: { r: any }) {
  const st = [
    ["Invited", r.status !== "PENDING"],
    ["Replied", r.replied],
    ["Settled", FINAL.includes(r.status)],
  ] as const;
  return (
    <div className="flex items-center gap-1" title={st.map(([n, d]) => `${n}: ${d ? "yes" : "not yet"}`).join(" · ")}>
      {st.map(([n, d], i) => (
        <span key={n} className="flex items-center gap-1">
          <span className={`h-2.5 w-2.5 rounded-full ${d ? (n === "Settled" && r.status !== "CONFIRMED" ? "bg-stone-400" : "bg-emerald-600") : "bg-stone-200"}`} />
          {i < st.length - 1 && <span className={`h-0.5 w-4 ${st[i + 1][1] ? "bg-emerald-600" : "bg-stone-200"}`} />}
        </span>
      ))}
    </div>
  );
}

function Invitations({ rows, currency, now }: { rows: any[]; currency: string; now: number }) {
  if (!rows.length) return <p className="py-4 text-center text-sm text-stone-500">Nothing in this filter.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-left text-sm">
        <thead className="text-xs uppercase tracking-wide text-stone-500">
          <tr><th className="p-2">Invite</th><th>Creator</th><th>Campaign</th><th>Progress</th><th>Status</th><th className="w-56">Offer (standard → max)</th><th className="text-right">Agreed</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const lo = Number(r.standard_fee), hi = Number(r.max_fee), cur = Number(r.current_offer);
            const pos = hi > lo ? Math.min(1, Math.max(0, (cur - lo) / (hi - lo))) : 0;
            return (
              <tr key={r.id} className="border-t border-stone-100 transition hover:bg-emerald-50/40">
                <td className="p-2 font-mono text-xs">{r.invite_id}</td>
                <td>
                  <div className="font-medium">{r.name}</div>
                  <div className="text-xs text-stone-500">{r.email}{r.do_not_contact ? " · do not contact" : ""}</div>
                </td>
                <td>{r.campaign}<div className="text-xs text-stone-500">post by {r.post_deadline} · {r.manager_email}</div></td>
                <td><Track r={r} /><div className="mt-1 text-[11px] text-stone-400">{ago(r.updated_at, now)}</div></td>
                <td><Badge s={r.status} /></td>
                <td className="pr-4">
                  <div className="relative h-2 rounded-full bg-gradient-to-r from-emerald-100 via-amber-100 to-rose-100">
                    <span className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-emerald-700 shadow transition-all duration-700" style={{ left: `${pos * 100}%` }} />
                  </div>
                  <div className="mt-1 flex justify-between text-[11px] tabular-nums text-stone-500">
                    <span>{money(currency, lo)}</span><b className="text-stone-700">{money(currency, cur)}</b><span>{money(currency, hi)}</span>
                  </div>
                </td>
                <td className="text-right font-semibold tabular-nums text-emerald-800">{r.status === "CONFIRMED" ? money(currency, r.agreed_fee) : "-"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Highlights rows that appeared since the last refresh. */
function useFresh(keys: string[]) {
  const sig = keys.join("|");
  const [state, setState] = useState<{ sig: string; known: Set<string> | null; fresh: Set<string> }>({ sig: "", known: null, fresh: new Set() });
  if (state.sig !== sig) {
    // First load highlights nothing; later loads highlight only new keys.
    setState({ sig, known: new Set(keys), fresh: new Set(state.known ? keys.filter((k) => !state.known!.has(k)) : []) });
  }
  return state.fresh;
}

function Emails({ rows, now }: { rows: any[]; now: number }) {
  const [open, setOpen] = useState<string | null>(null);
  const [dir, setDir] = useState<"ALL" | "OUT" | "IN">("ALL");
  const fresh = useFresh(rows.map((e) => String(e.id)));
  const list = rows.filter((e) => dir === "ALL" || e.direction === dir);
  return (
    <section className="rounded-2xl border border-white bg-white/80 p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="font-semibold">✉️ Email activity</h2>
        <div className="flex rounded-full bg-stone-100 p-0.5 text-xs">
          {(["ALL", "OUT", "IN"] as const).map((d) => (
            <button key={d} onClick={() => setDir(d)} className={`rounded-full px-3 py-1 transition ${dir === d ? "bg-white shadow-sm" : "text-stone-500"}`}>{d === "ALL" ? "All" : d === "OUT" ? "Sent" : "Replies"}</button>
          ))}
        </div>
      </div>
      {!list.length && <p className="text-sm text-stone-500">No emails yet.</p>}
      <ul className="max-h-[560px] space-y-1 overflow-y-auto pr-1 text-sm">
        {list.map((e) => (
          <li key={e.id} className={`rounded-lg px-2 py-2 ${fresh.has(String(e.id)) ? "flash" : ""} hover:bg-stone-50`}>
            <button className="w-full text-left" onClick={() => setOpen(open === e.id ? null : e.id)}>
              <div className="flex flex-wrap items-center gap-2">
                <span className={`grid h-6 w-6 place-items-center rounded-full text-xs ${e.direction === "IN" ? "bg-indigo-100 text-indigo-700" : "bg-emerald-100 text-emerald-700"}`}>{e.direction === "IN" ? "←" : "→"}</span>
                <span className="text-xs font-medium text-stone-600">{e.kind}</span>
                {e.invite_id && <span className="font-mono text-xs text-stone-500">{e.invite_id}</span>}
                <Badge s={e.status} />
                <span className="ml-auto text-xs text-stone-400" title={fmtTime(e.created_at)}>{ago(e.created_at, now)}</span>
              </div>
              <div className="mt-0.5 truncate text-stone-700">{e.direction === "IN" ? `from ${e.from_email}` : `to ${e.to_email}`}: {e.subject}</div>
              {e.ai_summary && <div className="mt-0.5 text-xs text-sky-700">🤖 {e.ai_summary}</div>}
              {e.last_error && e.status !== "SENT" && <div className="text-xs text-rose-700">{e.last_error}</div>}
            </button>
            {open === e.id && <pre className="rise mt-2 whitespace-pre-wrap rounded-lg bg-stone-50 p-3 font-sans text-xs ring-1 ring-stone-100">{e.body}</pre>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Activity({ rows, now }: { rows: any[]; now: number }) {
  const fresh = useFresh(rows.map((e) => `${e.created_at}${e.message}`));
  const dot = (l: string) => (l === "error" ? "bg-rose-500" : l === "warn" ? "bg-amber-400" : "bg-emerald-500");
  return (
    <section className="rounded-2xl border border-white bg-white/80 p-4 shadow-sm">
      <h2 className="mb-3 flex items-center gap-2 font-semibold"><span className="live-dot inline-block h-2 w-2 rounded-full bg-emerald-500 text-emerald-500" /> Live workflow</h2>
      <ol className="relative max-h-[560px] overflow-y-auto border-l border-stone-200 pl-4 text-sm">
        {rows.map((e) => (
          <li key={`${e.created_at}${e.message}`} className={`relative mb-3 rounded-lg px-1 ${fresh.has(`${e.created_at}${e.message}`) ? "flash" : ""}`}>
            <span className={`absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full ring-2 ring-white ${dot(e.level)}`} />
            <div className={e.level === "error" ? "text-rose-700" : e.level === "warn" ? "text-amber-800" : "text-stone-700"}>{e.message}</div>
            <div className="text-xs text-stone-400" title={fmtTime(e.created_at)}>{ago(e.created_at, now)}</div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function TestReply({ rows, onDone }: { rows: any[]; onDone: () => void }) {
  const [inv, setInv] = useState(rows[0]?.invite_id ?? "");
  const [body, setBody] = useState("");
  const [msg, setMsg] = useState("");
  const r = rows.find((x) => x.invite_id === inv);
  return (
    <section className="mb-6 rounded-2xl border border-dashed border-stone-300 bg-stone-50 p-4 text-sm">
      <h2 className="mb-2 font-medium">Test mode: simulate a creator reply</h2>
      <div className="flex flex-wrap gap-2">
        <select value={inv} onChange={(e) => setInv(e.target.value)} className="rounded border border-stone-300 bg-white px-2 py-1">
          {rows.map((x) => <option key={x.id} value={x.invite_id}>{x.invite_id} · {x.name}</option>)}
        </select>
        <input value={body} onChange={(e) => setBody(e.target.value)} placeholder="Reply text, e.g. “I'd do it for 15000”" className="min-w-72 flex-1 rounded border border-stone-300 bg-white px-2 py-1" />
        <button className="rounded bg-stone-800 px-3 py-1 text-white" onClick={async () => {
          if (!r || !body) return;
          const res = await fetch("/api/test/inbound", { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ from: r.email, subject: `Re: [${r.invite_id}] Glowleaf Skincare collaboration: ${r.campaign}`, body }) });
          setMsg((await res.json()).result);
          setBody("");
          await fetch("/api/run", { method: "POST" });
          onDone();
        }}>Send test reply</button>
      </div>
      {msg && <p className="mt-1 text-stone-500">Result: {msg}</p>}
    </section>
  );
}
