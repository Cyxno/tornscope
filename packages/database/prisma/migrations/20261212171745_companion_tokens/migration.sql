-- CreateTable
CREATE TABLE "CompanionToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "label" TEXT,
    "tokenHash" TEXT NOT NULL,
    "scopes" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "CompanionToken_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CompanionToken_tokenHash_key" ON "CompanionToken"("tokenHash");

-- CreateIndex
CREATE INDEX "CompanionToken_userId_idx" ON "CompanionToken"("userId");

-- AddForeignKey
ALTER TABLE "CompanionToken" ADD CONSTRAINT "CompanionToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
