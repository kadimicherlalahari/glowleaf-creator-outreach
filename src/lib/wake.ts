// Self-wake: while a campaign is running, the app calls its own /api/cron/wake about once a minute,
// so replies, reminders and the final report happen without any outside scheduler.
// Only one chain runs at a time (tracked in settings); a chain stops when no campaign is active.
//
// Self-healing (a stalled chain froze replies on 1 Dec 2026):
// - A call to the next link counts as successful as soon as that link has started (its heartbeat is in the
//   database), even if the HTTP response is slow or lost. A slow response never kills a healthy chain.
// - If the next link really cannot be started, the current link keeps the campaign moving itself
//   (runs again and retries) for as long as its function is allowed to run.
// - Only after that does the chain go quiet; it is then restarted by the next dashboard refresh (every
//   5 seconds while the dashboard is open), upload, manager decision or scheduled tick.
import "server-only";
import { randomUUID } from "node:crypto";
import { config } from "./config";
import { sql } from "./db";

/** Timings (mutable for tests). */
export const WAKE = {
  intervalMs: 55_000,
  staleAfterSec: 150,          // a chain that hasn't beaten for this long is considered dead
  callTimeoutMs: 10_000,       // per attempt to start the next link
  retryWaitsMs: [3_000, 10_000, 20_000],
};
export const WAKE_INTERVAL_MS = WAKE.intervalMs;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function hasActiveCampaign() {
  const [row] = await sql`select 1 from batches where status = 'ACTIVE' limit 1`;
  return !!row;
}

/** True if a link of this chain recorded a heartbeat after `since` (a database timestamp). */
async function beatSince(chainId: string, since: Date) {
  const [row] = await sql`select 1 from settings where key = 'wake_chain' and value = ${chainId} and updated_at > ${since}`;
  return !!row;
}

/**
 * Starts the next link of the chain. Only waits for the (instant) response, not for the work.
 * Returns true as soon as the next link has started, judged by its response or by its heartbeat.
 */
export async function callWake(chainId: string) {
  if (!config.cronSecret) return false;
  const [{ now: since }] = await sql`select now()`;
  for (let attempt = 0; attempt <= WAKE.retryWaitsMs.length; attempt++) {
    try {
      const res = await fetch(`${config.appUrl}/api/cron/wake?chain=${encodeURIComponent(chainId)}`, {
        headers: { Authorization: `Bearer ${config.cronSecret}` },
        signal: AbortSignal.timeout(WAKE.callTimeoutMs),
        cache: "no-store",
      });
      if (res.ok) return true;
      console.warn(`wake: next link answered ${res.status}`);
    } catch (err) {
      console.warn(`wake: next link call failed: ${(err as Error).message}`);
    }
    // The request may have reached the next link even though we got no (good) answer.
    if (await beatSince(chainId, since)) return true;
    if (attempt < WAKE.retryWaitsMs.length) await sleep(WAKE.retryWaitsMs[attempt]);
  }
  return beatSince(chainId, since);
}

/** Starts a new chain unless a healthy one is already running or there is nothing to do. */
export async function ensureWakeChain() {
  if (!config.cronSecret || !(await hasActiveCampaign())) return false;
  const id = randomUUID();
  // Take over only if there is no chain or the current one has gone quiet.
  const [claimed] = await sql`
    insert into settings (key, value, updated_at) values ('wake_chain', ${id}, now())
    on conflict (key) do update set value = ${id}, updated_at = now()
    where settings.value is null or settings.updated_at < now() - make_interval(secs => ${WAKE.staleAfterSec})
    returning key`;
  if (!claimed) return false;
  return callWake(id);
}

/** True if this chain is still the current one; also records a heartbeat. */
export async function heartbeat(chainId: string) {
  const [row] = await sql`update settings set updated_at = now()
                          where key = 'wake_chain' and value = ${chainId} returning key`;
  return !!row;
}

export async function endChain(chainId: string) {
  await sql`update settings set value = null where key = 'wake_chain' and value = ${chainId}`;
}

/**
 * The body of one link: run the background work, wait for the next minute, start the next link.
 * If the next link cannot be started, keep working here and retry until the time budget runs out.
 */
export async function runLink(chainId: string, tick: () => Promise<unknown>, budgetMs = 240_000) {
  const deadline = Date.now() + budgetMs;
  for (let round = 1; ; round++) {
    const started = Date.now();
    try {
      await tick();
    } catch (e) {
      console.error("wake tick failed", e);
    }
    if (!(await hasActiveCampaign())) {
      await endChain(chainId);
      return "finished";
    }
    const wait = WAKE.intervalMs - (Date.now() - started);
    if (wait > 0) await sleep(wait);
    if (!(await heartbeat(chainId))) return "replaced"; // a newer chain took over
    if (await callWake(chainId)) return "next";
    // Worst case for another round: a tick, the wait and a full set of retries.
    const roundCost = WAKE.intervalMs + WAKE.retryWaitsMs.reduce((a, b) => a + b, 0) + WAKE.callTimeoutMs * (WAKE.retryWaitsMs.length + 1);
    if (Date.now() + roundCost > deadline) {
      // Leave the chain row as it is: it is seen as stale after WAKE.staleAfterSec and the next
      // dashboard refresh, upload, decision or scheduled tick starts a new chain.
      console.error("wake chain stalled: the next link could not be started; it restarts on the next dashboard refresh, upload, decision or scheduled tick");
      return "stalled";
    }
    console.warn(`wake: next link did not start (round ${round}); this link keeps the campaign moving and retries`);
  }
}
