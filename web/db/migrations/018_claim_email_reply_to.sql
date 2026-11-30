-- 018: claim_emails keeps the sender's Reply-To and the message's References.
--
-- Replying to an insurer from the claim page needs two things the inbound row did
-- not record: where the insurer wants replies sent (Reply-To, often a case-handler
-- address unlike the From) and the thread's Message-ID chain (References), so our
-- reply threads under theirs.
--
-- reply_to   — one bare lower-cased address, or null (no header, or several addresses)
-- references — the References header split into Message-IDs, or null
-- Both are null on rows stored before this migration and on outbound rows.
--
-- Deploying the code before this runs is safe: the insert that carries the two
-- fields is rejected, ingest retries without them, and the email is still stored
-- (replies to it then fall back to its From address).
--
-- Safe to re-run. Apply by hand to dev AND prod (see docs/status.md promote checklist).

alter table claim_emails add column if not exists reply_to text;
alter table claim_emails add column if not exists "references" text[];

insert into public.schema_migrations(version) values ('018') on conflict do nothing;
