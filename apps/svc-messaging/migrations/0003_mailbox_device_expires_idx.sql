CREATE INDEX IF NOT EXISTS "mailbox_device_expires_idx" ON "messaging"."mailbox" USING btree ("device_id","expires_at");
