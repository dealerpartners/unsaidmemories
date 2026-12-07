-- acct_ap_bills memo + source columns.
-- The live books already carry these columns (verified 2026-12-07 via
-- GET /api/accounting/bills/[id], which returns memo/source on every
-- row); this migration records them so a fresh database built from the
-- repo matches live. The bills API stores the create-form memo here
-- and the Bills screen reads the capture source from it.
ALTER TABLE public.acct_ap_bills
  ADD COLUMN IF NOT EXISTS memo text,
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual';
