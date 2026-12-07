-- Persist minted guest invite links so per-link usage caps (max-uses) can be
-- enforced server-authoritatively and survive restarts. The signed token still
-- carries the jti; this table tracks how many times each jti has been redeemed.
CREATE TABLE "room_invites" (
    "id" TEXT NOT NULL,
    "jti" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "maxUses" INTEGER,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "room_invites_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "room_invites_jti_key" ON "room_invites"("jti");

-- CreateIndex
CREATE INDEX "room_invites_roomId_idx" ON "room_invites"("roomId");

-- AddForeignKey
ALTER TABLE "room_invites" ADD CONSTRAINT "room_invites_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
