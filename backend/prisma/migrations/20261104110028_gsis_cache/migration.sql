-- CreateTable
CREATE TABLE "GsisCache" (
    "key" TEXT NOT NULL,
    "payload" JSONB,
    "blob" BYTEA,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GsisCache_pkey" PRIMARY KEY ("key")
);
