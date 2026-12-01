import "server-only";
import postgres from "postgres";

type Sql = postgres.Sql<Record<string, never>>;
const g = globalThis as unknown as { __sql?: Sql };

function create(): Sql {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  return postgres(process.env.DATABASE_URL, {
    max: Number(process.env.DB_POOL_MAX ?? 5),
    idle_timeout: 20,
    prepare: false, // works with Neon's pooled (PgBouncer) connection string
    types: {
      // numeric -> JS number, date -> 'YYYY-MM-DD' string (no timezone shifting)
      numeric: { to: 1700, from: [1700], serialize: (x: unknown) => String(x), parse: (x: string) => Number(x) },
      date: { to: 1082, from: [1082], serialize: (x: unknown) => String(x), parse: (x: string) => x },
    },
  }) as unknown as Sql;
}

// Lazy so that `next build` works without a database.
export const sql: Sql = new Proxy((() => {}) as unknown as Sql, {
  get(_t, prop) {
    g.__sql ??= create();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const v = (g.__sql as any)[prop];
    return typeof v === "function" ? v.bind(g.__sql) : v;
  },
  apply(_t, _this, args) {
    g.__sql ??= create();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (g.__sql as any)(...args);
  },
});

export async function logEvent(
  message: string,
  opts: { batchId?: string | null; invitationId?: number | null; level?: "info" | "warn" | "error" } = {},
) {
  await sql`insert into events (batch_id, invitation_id, level, message)
            values (${opts.batchId ?? null}, ${opts.invitationId ?? null}, ${opts.level ?? "info"}, ${message})`;
}

export async function getSetting(key: string) {
  const [row] = await sql`select value from settings where key = ${key}`;
  return (row?.value as string | undefined) ?? null;
}

export async function setSetting(key: string, value: string | null) {
  await sql`insert into settings (key, value, updated_at) values (${key}, ${value}, now())
            on conflict (key) do update set value = excluded.value, updated_at = now()`;
}

export type Invitation = {
  id: number; batch_id: string; invite_id: string; creator_id: string; campaign: string;
  deliverables: string; post_deadline: string; manager_email: string; status: string;
  current_offer: number; final_offer_made: boolean; agreed_fee: number | null;
  clarification_asked: boolean; replied: boolean; do_not_contact: boolean;
  invited_at: Date | null; reminder_sent_at: Date | null;
  // joined creator fields
  name: string; email: string; niche: string; standard_fee: number; max_fee: number;
};

export async function loadInvitation(id: number): Promise<Invitation | null> {
  const [row] = await sql`
    select i.*, c.name, c.email, c.niche, c.standard_fee, c.max_fee
    from invitations i join creators c on c.batch_id = i.batch_id and c.creator_id = i.creator_id
    where i.id = ${id}`;
  return (row as unknown as Invitation) ?? null;
}
