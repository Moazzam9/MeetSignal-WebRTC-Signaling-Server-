-- Optional room expiry (TTL). When the timestamp is reached the room is closed and
-- every active peer/waiting participant is evicted with a room-closed event.
ALTER TABLE "rooms" ADD COLUMN "expiresAt" TIMESTAMP(3);
