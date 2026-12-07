-- Demo access & abuse protection.
-- isDemo marks the seeded demo host/moderator/guest so credential changes are refused.
-- isSeeded marks the sample demo rooms so demo users cannot close, delete, or reconfigure them.
ALTER TABLE "users" ADD COLUMN "isDemo" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "rooms" ADD COLUMN "isSeeded" BOOLEAN NOT NULL DEFAULT false;
