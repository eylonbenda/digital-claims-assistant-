-- 017: claim_emails records what happened to the copy sent to the business mailbox.
--
-- An inbound email that reached only our address is copied to the business's
-- claims_mailbox ("[OpenTik] …", api/inbound/email/route.ts). Until now nothing
-- recorded whether that copy went out, so a failed copy was invisible to the clerk.
--
-- forward_status (null = before this migration, or not an inbound message):
--   sent           — the copy was sent
--   already_has_it — skipped: the mailbox was already a recipient (insurer "reply all")
--   no_mailbox     — skipped: the business has no claims_mailbox set
--   failed         — sending the copy failed (also reported to prod error alerts)
--
-- Deploying the code before this runs is safe: the status write fails, is logged,
-- and the webhook still answers 200; the claim page simply shows no copy status.
--
-- Safe to re-run. Apply by hand to dev AND prod (see docs/status.md promote checklist).

alter table claim_emails add column if not exists forward_status text;
alter table claim_emails add column if not exists forward_at timestamptz;
alter table claim_emails drop constraint if exists claim_emails_forward_status_check;
alter table claim_emails add constraint claim_emails_forward_status_check
  check (forward_status in ('sent', 'already_has_it', 'no_mailbox', 'failed'));

insert into public.schema_migrations(version) values ('017') on conflict do nothing;
