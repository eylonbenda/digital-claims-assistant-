-- Digital Claims Assistant — initial Postgres schema (Supabase).
-- Run in the Supabase SQL editor. Mirrors docs/architecture.md.
-- Agents see only their own claims (RLS). Client access is via a signed access_token,
-- handled server-side with the service role (bypasses RLS), not via anon RLS.

-- ---------- enums ----------
create type claim_type as enum ('own_policy', 'third_party_report', 'third_party_settlement', 'unknown');
create type claim_status as enum ('created', 'in_progress', 'submitted', 'classified', 'form_generated', 'checklist_active', 'closed', 'abandoned');
create type fault_party as enum ('me', 'third_party', 'unknown');
create type doc_type as enum (
  'car_photo', 'drivers_license', 'vehicle_reg', 'third_party_doc', 'police_report',
  'garage_invoice', 'appraiser_report', 'no_claim_confirmation', 'insurance_history', 'demand_form', 'other',
  -- added by migration 004; the checklist references these by name
  'id_card',                 -- ת"ז (מנורה דורשת)
  'repair_receipt',          -- קבלה על תשלום (≠ garage_invoice)
  'loss_confirmation',       -- אישור הפסדים (≠ no_claim_confirmation)
  'lien_release',            -- אישור הסרת שיעבוד
  'info_consent',            -- הסכמה למשרד הרישוי
  'power_of_attorney',       -- ייפוי כוח §68
  'bank_details',            -- טופס בנק / שיק מבוטל / IBAN
  'vat_offset_confirmation', -- אישור רו"ח — עסקי
  'keys',                    -- מפתחות (גניבה)
  'assessor_fee_invoice',    -- חשבון שכ"ט שמאי
  'assessor_fee_receipt',    -- קבלה שכ"ט שמאי
  -- added by migration 011; evidence docs gating handling-status transitions
  'payment_notice',          -- הודעת תשלום
  'rejection_letter'         -- מכתב דחייה
);
create type task_track as enum ('own_policy', 'third_party_report', 'third_party_settlement');
create type task_status as enum ('todo', 'in_progress', 'blocked', 'done');

-- ---------- tables ----------
create table agencies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table agents (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid references agencies(id) on delete set null,
  auth_user_id uuid not null unique,            -- = auth.users.id
  name text,
  email text,
  phone text,
  -- Email (migration 013): the existing claims address (copied on sends, sent a copy of
  -- inbound mail) and the local part of the system address. A null alias = email off.
  claims_mailbox text,
  inbound_alias text unique,
  -- migration 014: garage | agent; null = unknown. A garage's name pre-fills the
  -- accident notice's garage.name.
  kind text check (kind in ('garage', 'agent')),
  -- migration 023: the per-business capture link (/i/<token>); null = none.
  intake_token text unique,
  created_at timestamptz not null default now()
);

create table claims (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references agents(id) on delete cascade,
  client_name text,
  client_phone text,
  claim_type claim_type not null default 'unknown',
  status claim_status not null default 'created',
  urgent boolean not null default false,
  fault fault_party,
  access_token text not null unique default encode(gen_random_bytes(24), 'hex'),
  policy_insurer text,
  at_fault_insurer text,
  summary_json jsonb,                            -- Claude structured summary + missing-info
  checklist_state jsonb not null default '{}'::jsonb,  -- manual milestone ticks
  -- Circumstance flags (migration 004) — drive the conditional checklist sections.
  theft                boolean not null default false,
  lien                 boolean not null default false,
  business_use         boolean not null default false,
  policy_activated     boolean not null default false,
  garage_network_rider boolean not null default false,
  no_repair            boolean not null default false,  -- migration 021: claim by estimate, car not repaired
  -- Post-send handling lifecycle (migration 011). null = not yet sent to the insurer.
  handling_status text check (
    handling_status is null or handling_status in (
      'sent', 'docs_requested', 'approved_awaiting_payment',
      'partial_paid', 'paid', 'rejected', 'appeal', 'legal'
    )
  ),
  handling_status_changed_at timestamptz,
  -- Money (migration 012): what was demanded from the insurer / what was paid. ILS, optional.
  demand_amount numeric(12, 2) check (demand_amount is null or demand_amount >= 0),
  paid_amount numeric(12, 2) check (paid_amount is null or paid_amount >= 0),
  -- Garage photo intake (migration 023): the plate the workshop typed (digits only),
  -- and a car photographed in the yard the clerk hasn't turned into a claim yet.
  plate text,
  intake_pending boolean not null default false,
  -- The insurer's own numbers (migration 022), as the clerk typed them. Inbound mail
  -- whose subject carries one is filed on the claim (matchClaim, 'insurer_number').
  insurer_claim_number text,
  insurer_policy_number text,
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  closed_at timestamptz
);
create index claims_agent_id_idx on claims (agent_id);
create index claims_status_idx on claims (status);
create index claims_agent_plate_idx on claims (agent_id, plate) where plate is not null;
create index claims_intake_pending_idx on claims (agent_id) where intake_pending;

create table third_parties (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references claims(id) on delete cascade,
  name text, phone text, id_number text, plate text, insurer text
);

create table claim_documents (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references claims(id) on delete cascade,
  type doc_type not null,
  storage_path text not null,
  mime text,
  uploaded_at timestamptz not null default now(),
  -- Replaced by a newer upload of a single-file type (migration 019): kept, never shown or sent.
  superseded_at timestamptz,
  superseded_by uuid references claim_documents(id) on delete set null
);

-- A read-only link sent to an appraiser (migration 020): /s/<token> shows the claim's
-- car photos + vehicle details and takes his report back. One active link per claim.
create table claim_shares (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references claims(id) on delete cascade,
  token text not null unique default encode(gen_random_bytes(24), 'hex'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  -- migration 023: a link made on the capture screen shows only these photos;
  -- null = every car photo on the claim (the clerk's link).
  doc_ids uuid[]
);
create index claim_shares_claim_id_idx on claim_shares (claim_id);

create table generated_forms (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references claims(id) on delete cascade,
  kind text not null,                            -- e.g. 'accident_notice'
  insurer text,
  storage_path text not null,
  created_at timestamptz not null default now()
);

create table tasks (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references claims(id) on delete cascade,
  title text not null,
  track task_track,
  status task_status not null default 'todo',
  due_at timestamptz,
  assignee text,
  -- task-engine columns (migration 006).
  key text,                                    -- stable template id ('chase_appraiser'); null for manual
  source text not null default 'template',     -- 'template' (engine-spawned) | 'manual' (agent-created)
  note text,
  completed_at timestamptz,
  created_at timestamptz not null default now()
);
create index tasks_claim_status_due_idx on tasks (claim_id, status, due_at);
-- At most one OPEN template task per (claim, key). A 'done' task frees the key,
-- allowing a justified re-spawn. Races between concurrent requests resolve here
-- as a 23505 that `runEngine` ignores — this index is load-bearing, not just a perf hint.
create unique index tasks_claim_key_open_uniq
  on tasks (claim_id, key)
  where key is not null and status <> 'done';

create table claim_events (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references claims(id) on delete cascade,
  type text not null,                            -- consent_given, step_completed, classified, ...
  payload_json jsonb,
  created_at timestamptz not null default now()
);

-- Agent's free-text state-of-play notes on a claim (migration 005).
create table claim_notes (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references claims(id) on delete cascade,
  body text not null,
  created_at timestamptz not null default now()
);
create index claim_notes_claim_id_idx on claim_notes (claim_id, created_at desc);

-- One cached morning brief per agent per UTC day (migration 007). Holds only the AI
-- ranking; the deterministic action fields are recomputed live on every read.
-- Without this table the brief silently re-runs the LLM on every dashboard load.
create table agent_briefs (
  agent_id   uuid not null references agents(id) on delete cascade,
  brief_date date not null,
  payload_json jsonb not null,
  created_at timestamptz not null default now(),
  primary key (agent_id, brief_date)
);

-- Append-only log of outbound-queue decisions (migration 008). One row per send/skip.
-- The queue itself is DERIVED on read from tasks + checklist state; only what
-- happened is persisted, so nothing here can go stale.
create table outbound_events (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references claims(id) on delete cascade,
  task_id uuid references tasks(id) on delete set null,
  task_key text not null,
  recipient_kind text not null default 'client',
  channel text not null default 'whatsapp',
  kind text not null check (kind in ('sent', 'skipped')),
  body_snapshot text,                          -- what actually went out (kind='sent' only)
  actor text not null default 'agent' check (actor in ('agent', 'system')),
  created_at timestamptz not null default now()
);
create index outbound_events_cooldown_idx
  on outbound_events (claim_id, task_key, created_at desc);

-- Email sent to insurers from the app, and what comes back (migration 013).
create table claim_emails (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references agents(id) on delete cascade,
  claim_id uuid references claims(id) on delete set null,      -- null = not filed on a claim yet
  direction text not null check (direction in ('outbound', 'inbound')),
  kind text not null default 'other' check (kind in ('business', 'insurer', 'other')),
  provider_id text unique,
  message_id text,
  in_reply_to text,
  from_addr text not null,
  to_addrs text[] not null default '{}',
  cc_addrs text[] not null default '{}',
  subject text not null default '',
  text_body text,
  match_method text check (match_method in ('subject_id', 'thread', 'auto_ack', 'insurer_number', 'plate_insurer', 'manual')),
  attachments_dropped boolean not null default false,
  delivery_failed boolean not null default false,
  received_at timestamptz not null default now(),
  -- migration 015: what the clerk decided about an inbound email — a handling
  -- status set from it, or 'none' (dismissed). Null = still waiting on her.
  handled_at timestamptz,
  handled_as text,
  -- migration 017: what happened to the copy sent to the business claims_mailbox
  -- (sent | already_has_it | no_mailbox | failed). Null = before 017 / outbound.
  forward_status text check (forward_status in ('sent', 'already_has_it', 'no_mailbox', 'failed')),
  forward_at timestamptz,
  -- migration 018: the sender's Reply-To (one bare address) and References (Message-IDs)
  -- of an inbound email, so a reply goes where they asked and threads under theirs.
  reply_to text,
  "references" text[]
);
create index claim_emails_agent_claim_idx on claim_emails (agent_id, claim_id, received_at desc);
create index claim_emails_message_id_idx on claim_emails (message_id);

create table claim_email_attachments (
  id uuid primary key default gen_random_uuid(),
  email_id uuid not null references claim_emails(id) on delete cascade,
  filename text not null,
  mime text,
  size_bytes integer,
  storage_path text not null
);
create index claim_email_attachments_email_idx on claim_email_attachments (email_id);

-- ---------- RLS ----------
-- Every public table MUST enable RLS — web/scripts/check-rls.mjs enforces this in CI.
-- agencies: RLS on, no policy (service role only) — migration 009.
alter table agencies enable row level security;
alter table agents enable row level security;
alter table claims enable row level security;
alter table third_parties enable row level security;
alter table claim_documents enable row level security;
alter table generated_forms enable row level security;
alter table claim_shares enable row level security;
alter table tasks enable row level security;
alter table claim_events enable row level security;
alter table claim_notes enable row level security;
alter table agent_briefs enable row level security;
alter table outbound_events enable row level security;
alter table claim_emails enable row level security;
alter table claim_email_attachments enable row level security;

create policy "agent reads own row" on agents
  for select using (auth_user_id = auth.uid());

create policy "agent owns claim" on claims
  for all
  using (agent_id in (select id from agents where auth_user_id = auth.uid()))
  with check (agent_id in (select id from agents where auth_user_id = auth.uid()));

-- child tables: visible/editable when the parent claim belongs to the agent.
create or replace function claim_belongs_to_me(cid uuid) returns boolean
language sql security invoker stable
set search_path = public -- pinned (009): `claims` / `agents` can't be shadowed
as $$
  select exists (
    select 1 from claims c
    join agents a on a.id = c.agent_id
    where c.id = cid and a.auth_user_id = auth.uid()
  );
$$;

create policy "child: third_parties" on third_parties for all
  using (claim_belongs_to_me(claim_id)) with check (claim_belongs_to_me(claim_id));
create policy "child: claim_documents" on claim_documents for all
  using (claim_belongs_to_me(claim_id)) with check (claim_belongs_to_me(claim_id));
create policy "child: generated_forms" on generated_forms for all
  using (claim_belongs_to_me(claim_id)) with check (claim_belongs_to_me(claim_id));
create policy "child: claim_shares" on claim_shares for all
  using (claim_belongs_to_me(claim_id)) with check (claim_belongs_to_me(claim_id));
create policy "child: tasks" on tasks for all
  using (claim_belongs_to_me(claim_id)) with check (claim_belongs_to_me(claim_id));
create policy "child: claim_events" on claim_events for all
  using (claim_belongs_to_me(claim_id)) with check (claim_belongs_to_me(claim_id));
create policy "child: claim_notes" on claim_notes for all
  using (claim_belongs_to_me(claim_id)) with check (claim_belongs_to_me(claim_id));

-- agent_briefs hangs off agents, not claims. Agents read their own briefs via the
-- anon/auth client; writes go through the service client only (no insert/update policy).
create policy "agent reads own briefs" on agent_briefs for select
  using (agent_id in (select id from agents where auth_user_id = auth.uid()));

-- outbound_events is append-only. Agents read own rows via the auth client; writes
-- go through the service client only (no insert/update policy on purpose).
create policy "child: outbound_events" on outbound_events for select
  using (claim_belongs_to_me(claim_id));

-- ---------- grants ----------
-- PostgREST needs explicit grants even with the service role key.
-- anon gets NO table/sequence access (migration 009): nothing queries tables without a
-- session — agents use `authenticated`, claimant routes use `service_role`.
grant usage on schema public to anon, authenticated, service_role;
grant all on all tables    in schema public to authenticated, service_role;
grant all on all sequences in schema public to authenticated, service_role;
grant all on all routines  in schema public to anon, authenticated, service_role;

alter default privileges in schema public
  grant all on tables    to authenticated, service_role;
alter default privileges in schema public
  grant all on sequences to authenticated, service_role;
alter default privileges in schema public
  grant all on routines  to anon, authenticated, service_role;

-- ---------- schema version (migration 010) ----------
-- Which migrations this database has run; /api/health compares it to the migration
-- files baked into the build and 503s when the DB is behind. Every new migration
-- ends with its own `insert into public.schema_migrations(version) values ('NNN')
-- on conflict do nothing;` — keep this backfill in step when folding one in here.
-- Service role only: RLS on, no policies, and the blanket grants above revoked.
-- Kept after the grants block on purpose so the revoke wins.
create table public.schema_migrations (
  version    text primary key,
  applied_at timestamptz not null default now()
);
alter table public.schema_migrations enable row level security;
revoke all on public.schema_migrations from anon, authenticated;
grant all on public.schema_migrations to service_role;
insert into public.schema_migrations(version) values
  ('001'), ('002'), ('003'), ('004'), ('005'),
  ('006'), ('007'), ('008'), ('009'), ('010')
on conflict do nothing;

-- claim_emails: the agent reads its own rows (keyed on agent_id — an unfiled message
-- has no claim); writes go through the service client only. Migration 013.
create policy "agent reads own emails" on claim_emails for select
  using (agent_id in (select id from agents where auth_user_id = auth.uid()));
create policy "agent reads own email attachments" on claim_email_attachments for select
  using (email_id in (select id from claim_emails));
