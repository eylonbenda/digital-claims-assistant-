# Fee invoice inside the appraiser report → checklist — design

**Status:** approved 2026-11-28 (approach A). Short design for a small change. Follows
`2026-11-23-appraiser-amounts-design.md` § "Addition, 2026-11-25".

## Intent
Appraisers sometimes send the report and their fee invoice as one PDF. It is filed as
`appraiser_report`, so the third-party-report checklist item "חשבון שכ"ט שמאי"
(`assessor_fee_invoice`) stays open, and the chase task and submission packet treat the
invoice as missing even though it is on file.

## Goals
- When the file really contains the fee invoice, the item closes without the clerk doing
  anything, everywhere the checklist is computed.
- The clerk can see that the invoice was found inside the report, and undo it.

## Non-goals
- Other tracks: the item exists only on `third_party_report`, the only track whose
  documents are read for amounts.
- The opposite bundle (a file the clerk filed as a fee invoice that also holds the report).
- Splitting the PDF into its parts.

## Anti-goals
- A fee **line** in the report is not the invoice. The insurer needs the invoice, so the
  item closes only when the model says the invoice pages themselves are in the file.
- Deleting the extra filing must never delete the report's file.
- The insurer packet must not attach the same file twice.

## Approaches
1. **Second row on the same file (chosen).** A `claim_documents` row of type
   `assessor_fee_invoice` with the report's `storage_path`. No migration; the six
   `satisfiedDocTypes` call sites work unchanged.
2. **`also_types` column.** Cleaner model, but a manual migration in dev and prod and a
   select change at six call sites — a forgotten prod migration 500s all of them.

## Design
- **Detection:** the report call's schema gains `contains_fee_invoice`; the result
  carries `fee_invoice_included` (true only when confident). Stored on the extraction
  event for measurement.
- **Filing:** `recordDocAmounts`, for a report with `fee_invoice_included`, inserts the
  second row (same path and mime) unless one of that type already points at the path,
  then runs the task engine for `assessor_fee_invoice`. Event `document_bundled
  { document_id, source_document_id, type }`.
- **The original:** of the rows sharing a path, the earliest (`uploaded_at`, then id) is
  the file's original filing; the others are filings of a part of it.
- **Delete:** deleting the original deletes every row on the path and the Storage object
  (the file is gone). Deleting another row deletes only that row; the object stays.
- **Submission:** attachments are de-duplicated by path; a repeated path adds its label to
  the first one ("דוח שמאי + חשבון שכ"ט שמאי").
- **UI:** a non-original row shows "בתוך: <type of the original>", and its delete prompt
  says the file stays; the original's prompt says the other filings go with it.
- Re-filing either row keeps working as today; nothing special is done for it.

## Left to the builder
Prompt wording, exact Hebrew copy.
