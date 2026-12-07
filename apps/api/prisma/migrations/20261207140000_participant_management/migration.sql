-- CreateEnum
CREATE TYPE "RoomPermission" AS ENUM ('EVERYONE', 'STAFF');

-- AlterTable
ALTER TABLE "rooms" ADD COLUMN     "chatPermission" "RoomPermission" NOT NULL DEFAULT 'EVERYONE',
ADD COLUMN     "screenSharePermission" "RoomPermission" NOT NULL DEFAULT 'EVERYONE';

-- CreateTable
CREATE TABLE "room_blocks" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "userId" TEXT,
    "inviteJti" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "room_blocks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "room_blocks_roomId_idx" ON "room_blocks"("roomId");

-- CreateIndex
CREATE UNIQUE INDEX "room_blocks_roomId_userId_key" ON "room_blocks"("roomId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "room_blocks_roomId_inviteJti_key" ON "room_blocks"("roomId", "inviteJti");

-- AddForeignKey
ALTER TABLE "room_blocks" ADD CONSTRAINT "room_blocks_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
