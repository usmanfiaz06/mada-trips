-- Per-lease switch for the automatic monthly client billing the ops agent runs.
ALTER TABLE leases ADD COLUMN IF NOT EXISTS auto_bill boolean NOT NULL DEFAULT true;
