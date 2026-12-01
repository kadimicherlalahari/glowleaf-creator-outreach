-- Glowleaf Creator Outreach schema (Postgres / Neon). Safe to run repeatedly.

create table if not exists batches (
  id uuid primary key default gen_random_uuid(),
  filename text not null,
  owner_email text not null,
  status text not null,                       -- INVALID | ACTIVE | REPORTED
  errors jsonb not null default '[]'::jsonb,  -- validation errors for INVALID uploads
  created_at timestamptz not null default now(),
  report_due_at timestamptz,
  reported_at timestamptz
);

create table if not exists creators (
  batch_id uuid not null references batches(id) on delete cascade,
  creator_id text not null,
  name text not null,
  email text not null,
  niche text not null,
  standard_fee numeric(12,2) not null,
  max_fee numeric(12,2) not null,
  primary key (batch_id, creator_id)
);

create table if not exists invitations (
  id serial primary key,
  batch_id uuid not null references batches(id) on delete cascade,
  invite_id text not null,
  creator_id text not null,
  campaign text not null,
  deliverables text not null,
  post_deadline date not null,
  manager_email text not null,
  -- PENDING (invite not sent yet) | INVITED | NEGOTIATING | ESCALATED | CONFIRMED | DECLINED | NO_RESPONSE
  status text not null default 'PENDING',
  current_offer numeric(12,2) not null,       -- the latest fee we have put to the creator
  final_offer_made boolean not null default false,
  agreed_fee numeric(12,2),                   -- set only when CONFIRMED
  clarification_asked boolean not null default false,
  replied boolean not null default false,
  do_not_contact boolean not null default false,
  invited_at timestamptz,
  reminder_sent_at timestamptz,
  last_inbound_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (batch_id, invite_id),
  foreign key (batch_id, creator_id) references creators(batch_id, creator_id)
);

create table if not exists emails (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid references batches(id) on delete cascade,
  invitation_id int references invitations(id) on delete cascade,
  direction text not null,          -- OUT | IN
  kind text not null,               -- INVITE | REMINDER | NEGOTIATION | VALIDATION | ESCALATION | REPORT | REPLY
  to_email text not null,
  cc text,
  from_email text,
  subject text not null,
  body text not null,
  in_reply_to text,                 -- Message-ID header we are replying to (threading)
  -- OUT: QUEUED | SENDING | SENT | FAILED      IN: RECEIVED | PROCESSING | PROCESSED | DUPLICATE | IGNORED
  status text not null,
  attempts int not null default 0,
  last_error text,
  next_attempt_at timestamptz not null default now(),
  provider_id text,                 -- Resend id (OUT) / Message-ID header (IN)
  gmail_message_id text unique,     -- dedupes inbound replies fetched more than once
  body_hash text,                   -- dedupes the same reply text sent twice
  ai_summary text,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index if not exists emails_out_queue on emails (status, next_attempt_at) where direction = 'OUT';
create index if not exists emails_invitation on emails (invitation_id, created_at);

create table if not exists escalations (
  id serial primary key,
  invitation_id int not null references invitations(id) on delete cascade,
  reason text not null,
  creator_message text not null,
  status text not null default 'PENDING',   -- PENDING | APPROVED | REJECTED
  manager_note text,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

create table if not exists events (
  id serial primary key,
  batch_id uuid references batches(id) on delete cascade,
  invitation_id int references invitations(id) on delete cascade,
  level text not null default 'info',       -- info | warn | error
  message text not null,
  created_at timestamptz not null default now()
);

create table if not exists settings (
  key text primary key,
  value text,
  updated_at timestamptz not null default now()
);

-- Gmail threading (sending through Gmail keeps each creator's emails in one conversation)
alter table invitations add column if not exists gmail_thread_id text;
alter table invitations add column if not exists invite_message_id text;
create index if not exists invitations_thread on invitations (gmail_thread_id);

-- Formatted (HTML) version of an email, sent alongside the plain text (used by the final report)
alter table emails add column if not exists html text;
