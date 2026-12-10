-- Trash: deleting a thread sets deleted_at instead of removing it. Trashed
-- threads are hidden from every listing, count, and search, can be restored
-- from the Trash view, and are permanently deleted by the email worker's
-- cron 30 days after deleted_at.
ALTER TABLE threads_index ADD COLUMN deleted_at INTEGER;
CREATE INDEX threads_index_deleted_at ON threads_index(deleted_at) WHERE deleted_at IS NOT NULL;
