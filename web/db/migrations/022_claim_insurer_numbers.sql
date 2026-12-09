-- 022: the insurer's own claim number and policy number on a claim, and a
-- match_method for mail filed by them.
--
-- Insurer system mail carries only the insurer's numbers, never our claim short id
-- (Shlomo, 2026-12-03: "מכתב דרישת מסמכים 110569813526", "261200030296 CRM:…"), so it
-- landed unmatched in the inbox. The clerk enters the numbers in the claim cockpit;
-- inbound mail whose subject carries one of them, for exactly one claim of the
-- business, is filed on that claim (matchClaim, method 'insurer_number').
-- Stored as typed (free text); matching compares digits with leading zeros stripped.
--
-- Until this is applied the cockpit card is hidden and ingest matches as before;
-- nothing else breaks. Safe to re-run. Dev AND prod by hand.
-- (Numbered 022: 021 is taken by the open no-repair PR.)

alter table claims add column if not exists insurer_claim_number text;
alter table claims add column if not exists insurer_policy_number text;

alter table claim_emails drop constraint if exists claim_emails_match_method_check;
alter table claim_emails add constraint claim_emails_match_method_check
  check (match_method in ('subject_id', 'thread', 'auto_ack', 'insurer_number', 'manual'));

insert into public.schema_migrations(version) values ('022') on conflict do nothing;
