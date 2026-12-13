-- 024: a match_method for inbound mail filed by plate + insurer.
--
-- An insurer's first message about a claim ("נפתחה תביעה 7426000030052", Hachshara,
-- 2026-12-09) carries neither our short id nor a thread nor an insurer number already
-- stored on the claim, so it landed in the inbox. It does carry the car's plate. Ingest
-- now files it when the sender's domain is the claim's insurer and exactly one open
-- claim of the business has that plate (claimByPlateAndInsurer, method 'plate_insurer').
--
-- Until this is applied, a message matched that way fails the check constraint on
-- insert: the webhook answers 500 and the provider retries it until it is. Apply BEFORE
-- the code deploys. Safe to re-run. Dev AND prod by hand.

alter table claim_emails drop constraint if exists claim_emails_match_method_check;
alter table claim_emails add constraint claim_emails_match_method_check
  check (match_method in ('subject_id', 'thread', 'auto_ack', 'insurer_number', 'plate_insurer', 'manual'));

insert into public.schema_migrations(version) values ('024') on conflict do nothing;
