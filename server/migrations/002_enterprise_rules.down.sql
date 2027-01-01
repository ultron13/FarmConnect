-- There is no way back that keeps the money right: the older step let each side
-- write facts that this one refuses. Restore a backup instead (npm run backup).
DO $$ BEGIN
  RAISE EXCEPTION 'step 002 cannot be taken back; restore a backup from before it';
END $$;
