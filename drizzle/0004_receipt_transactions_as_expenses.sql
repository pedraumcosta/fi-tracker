-- Data fix: a scanned receipt saved as a new transaction was stored with a
-- positive amount, so it counted as income. Receipts are purchases: flip the
-- affected rows to expenses. Rows that are already negative, and rows from
-- other sources (manual, imports), are not touched. No-op on a fresh database.
UPDATE "transactions" SET "amount_minor" = -"amount_minor" WHERE "source" = 'receipt' AND "amount_minor" > 0;
