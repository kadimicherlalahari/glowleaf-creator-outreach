// Self-wake: while a campaign is running, the app calls its own /api/cron/wake about once a minute,
// so replies, reminders and the final report happen without any outside scheduler.
// Only one chain runs at a time (tracked in settings); a chain stops when no campaign is active.
// If a chain ever breaks, the next upload, manager decision or dashboard visit starts a new one.
import "server-only";
import { randomUUID } from "node:crypto";
import { config } from "./config";
import { sql } from "./db";

export const WAKE_INTERVAL_MS = 55_000;
const STALE_AFTER_SEC = 150; // a chain that hasn't beaten for this long is considered dead

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function hasActiveCampaign() {
  const [row] = await sql`select 1 from batches where status = 'ACTIVE' limit 1`;
  return !!row;
}

/**
 * Calls the next link of the chain. Only waits for the (instant) response, not for the work.
 * Retries for about a minute: during a deployment the app's URL can fail for a few seconds.
 */
export async function callWake(chainId: string) {
  if (!config.cronSecret) return false;
  const waits = [2_000, 4_000, 8_000, 15_000, 30_000];
  for (let attempt = 0; attempt <= waits.length; attempt++) {
    try {
      const res = await fetch(`${config.appUrl}/api/cron/wake?chain=${encodeURIComponent(chainId)}`, {
        headers: { Authorization: `Bearer ${config.cronSecret}` },
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
      });
      if (res.ok) return true;
    } catch {
      /* retry */
    }
    if (attempt < waits.length) await sleep(waits[attempt]);
  }
  return false;
}

/** Starts a new chain unless a healthy one is already running or there is nothing to do. */
export async function ensureWakeChain() {
  if (!config.cronSecret || !(await hasActiveCampaign())) return false;
  const id = randomUUID();
  // Take over only if there is no chain or the current one has gone quiet.
  const [claimed] = await sql`
    insert into settings (key, value, updated_at) values ('wake_chain', ${id}, now())
    on conflict (key) do update set value = ${id}, updated_at = now()
    where settings.value is null or settings.updated_at < now() - make_interval(secs => ${STALE_AFTER_SEC})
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
