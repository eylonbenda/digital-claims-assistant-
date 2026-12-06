-- 020: a read-only link the business sends to an appraiser (שמאי).
--
-- The link (/s/<token>) shows the claim's car photos and vehicle details only, and
-- lets the appraiser upload his report back. Its own table rather than a column on
-- claims so a link can be revoked and re-issued without touching the client's
-- access_token. One active link per claim: creating a new one revokes the old.
-- Spec: docs/garage-photo-intake.md (Part A).
--
-- Until this is applied the "שיתוף עם שמאי" card is hidden and /s/<token> answers
-- "קישור לא תקף"; nothing else breaks. Safe to re-run. Dev AND prod by hand.

create table if not exists claim_shares (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references claims(id) on delete cascade,
  token text not null unique default encode(gen_random_bytes(24), 'hex'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index if not exists claim_shares_claim_id_idx on claim_shares (claim_id);

alter table claim_shares enable row level security;
drop policy if exists "child: claim_shares" on claim_shares;
create policy "child: claim_shares" on claim_shares for all
  using (claim_belongs_to_me(claim_id)) with check (claim_belongs_to_me(claim_id));

insert into public.schema_migrations(version) values ('020') on conflict do nothing;
