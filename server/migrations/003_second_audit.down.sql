-- There is no way back: orders and money made since then would be lost. Restore
-- a backup from before it: npm run restore -- backups/NAME.dump
DO $$ BEGIN RAISE EXCEPTION 'this step cannot be taken back: restore a backup'; END $$;
