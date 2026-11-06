-- CreateEnum
CREATE TYPE "BankTxStatus" AS ENUM ('PENDIENTE', 'CONCILIADO', 'IGNORADO');

-- CreateTable
CREATE TABLE "BankImport" (
    "id" SERIAL NOT NULL,
    "filename" VARCHAR(200) NOT NULL,
    "format" VARCHAR(10) NOT NULL,
    "fileHash" VARCHAR(64) NOT NULL,
    "total" INTEGER NOT NULL,
    "added" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BankImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankTransaction" (
    "id" SERIAL NOT NULL,
    "importId" INTEGER NOT NULL,
    "bookedAt" DATE NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "concept" VARCHAR(500) NOT NULL,
    "reference" VARCHAR(100),
    "dedupeKey" VARCHAR(40) NOT NULL,
    "status" "BankTxStatus" NOT NULL DEFAULT 'PENDIENTE',
    "paymentId" INTEGER,
    "ignoreReason" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BankTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BankImport_fileHash_key" ON "BankImport"("fileHash");

-- CreateIndex
CREATE UNIQUE INDEX "BankTransaction_dedupeKey_key" ON "BankTransaction"("dedupeKey");

-- CreateIndex
CREATE UNIQUE INDEX "BankTransaction_paymentId_key" ON "BankTransaction"("paymentId");

-- CreateIndex
CREATE INDEX "BankTransaction_importId_idx" ON "BankTransaction"("importId");

-- CreateIndex
CREATE INDEX "BankTransaction_status_idx" ON "BankTransaction"("status");

-- CreateIndex
CREATE INDEX "BankTransaction_bookedAt_idx" ON "BankTransaction"("bookedAt");

-- AddForeignKey
ALTER TABLE "BankImport" ADD CONSTRAINT "BankImport_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankTransaction" ADD CONSTRAINT "BankTransaction_importId_fkey" FOREIGN KEY ("importId") REFERENCES "BankImport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankTransaction" ADD CONSTRAINT "BankTransaction_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
