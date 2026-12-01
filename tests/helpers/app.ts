// Boots the real app modules against a throwaway database, with emails logged instead of sent
// and the rule-based reader instead of Gemini (so tests are offline and repeatable).
import { startDb } from "./db.mjs";

export async function bootApp() {
  const db = await startDb();
  Object.assign(process.env, {
    DATABASE_URL: db.url, EMAIL_MODE: "log", GEMINI_API_KEY: "", AI_GATEWAY_MODELS: "off", APP_URL: "http://localhost:0",
    REMINDER_AFTER_MINUTES: "30", NO_RESPONSE_AFTER_MINUTES: "45", REPORT_AFTER_MINUTES: "110",
  });
  const origLog = console.log;
  console.log = (...a: unknown[]) => { if (!String(a[0]).startsWith("[email:log]")) origLog(...a); };
  const [dbm, upload, workflow, negotiation, email, config] = await Promise.all([
    import("../../src/lib/db"), import("../../src/lib/upload"), import("../../src/lib/workflow"),
    import("../../src/lib/negotiation"), import("../../src/lib/email"), import("../../src/lib/config"),
  ]);
  const sql = dbm.sql;

  /** A creator replies inside the invitation's conversation (as Gmail would deliver it). */
  let n = 0;
  async function reply(inviteId: string, body: string, opts: { from?: string; subject?: string; thread?: boolean } = {}) {
    const [inv] = await sql`select i.id, i.campaign, c.email from invitations i
      join batches b on b.id = i.batch_id and b.status = 'ACTIVE'
      join creators c on c.batch_id = i.batch_id and c.creator_id = i.creator_id where i.invite_id = ${inviteId}`;
    return negotiation.ingestInbound({
      externalId: `t-${Date.now()}-${n++}`, from: opts.from ?? inv.email,
      subject: opts.subject ?? `Re: [${inviteId}] Glowleaf Skincare collaboration: ${inv.campaign}`, body,
      threadId: opts.thread === false ? null : `log-thread-${inv.id}`,
    });
  }
  const tick = () => workflow.runTick();
  const inv = async (inviteId: string) => (await sql`select i.* from invitations i join batches b on b.id = i.batch_id
    where i.invite_id = ${inviteId} order by b.created_at desc limit 1`)[0];
  const outbox = (where: { kind?: string; to?: string } = {}) => sql`select * from emails where direction = 'OUT'
    and (${where.kind ?? null}::text is null or kind = ${where.kind ?? null}) and (${where.to ?? null}::text is null or to_email = ${where.to ?? null})
    order by created_at`;

  async function stop() {
    await sql.end({ timeout: 1 });
    await db.stop();
    console.log = origLog;
  }
  return { sql, upload, workflow, negotiation, email, config: config.config, reply, tick, inv, outbox, stop };
}
