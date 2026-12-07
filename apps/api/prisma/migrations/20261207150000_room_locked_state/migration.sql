-- Persist the host-controlled room lock flag so it survives API restarts.
ALTER TABLE "rooms" ADD COLUMN "locked" BOOLEAN NOT NULL DEFAULT false;
