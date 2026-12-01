-- 019: a document can be replaced by a newer one of the same single-file type.
--
-- The old row is kept (so it can be restored) but marked superseded: every read
-- of claim_documents in the app filters superseded_at is null (activeDocuments).
-- superseded_by names the row that replaced it.
--
-- APPLY BEFORE DEPLOYING THE CODE: the app filters on superseded_at, so without
-- this column every document read fails. Safe to re-run. Dev AND prod by hand.

alter table claim_documents add column if not exists superseded_at timestamptz;
alter table claim_documents add column if not exists superseded_by uuid references claim_documents(id) on delete set null;

insert into public.schema_migrations(version) values ('019') on conflict do nothing;
