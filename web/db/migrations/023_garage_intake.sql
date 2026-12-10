-- 023: garage photo intake — the workshop photographs a car as it arrives.
--
-- A per-business capture link (/i/<agents.intake_token>) lets a body man type a
-- plate and shoot photos with no login. The photos join an open claim of the
-- business with that plate, or start a new claim that waits (intake_pending) until
-- the clerk adds the client or merges it into another claim. The link can create
-- and add photos only; it reads nothing back.
-- Spec: docs/garage-photo-intake.md (Part B).
--
-- Numbered 023 because 021 is taken by an open PR (021_claim_no_repair.sql).
--
-- Until this is applied the settings card and the intake block are hidden, the
-- capture link answers "קישור לא תקף", and /api/health 503s; nothing else breaks.
-- Safe to re-run. Dev AND prod by hand.

-- Null = no capture link. Rotating it is how a lost link is cut off.
alter table agents add column if not exists intake_token text unique;

-- The plate as the workshop typed it (digits only). Claims from the client wizard
-- keep their plate in summary_json; matching reads both.
alter table claims add column if not exists plate text;
-- A car photographed in the yard that the clerk hasn't turned into a claim yet.
alter table claims add column if not exists intake_pending boolean not null default false;

-- A share link created from the capture screen ("שליחה לשמאי") shows only the
-- photos shot in that session (their claim_documents ids), never the rest of the
-- claim — so the anonymous capture link can't be used to read a claim by plate.
-- Null = every car photo on the claim (the clerk's link, migration 020). Scoped
-- links are separate rows and don't revoke the clerk's link.
alter table claim_shares add column if not exists doc_ids uuid[];

create index if not exists claims_agent_plate_idx on claims (agent_id, plate) where plate is not null;
create index if not exists claims_intake_pending_idx on claims (agent_id) where intake_pending;

insert into public.schema_migrations(version) values ('023') on conflict do nothing;
