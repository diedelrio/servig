-- CreateEnum
CREATE TYPE "SepaBatchStatus" AS ENUM ('CREADA', 'CERRADA', 'ANULADA');

-- CreateEnum
CREATE TYPE "SepaItemStatus" AS ENUM ('PENDIENTE', 'COBRADO', 'DEVUELTO');

-- CreateTable
CREATE TABLE "SepaMandate" (
    "id" SERIAL NOT NULL,
    "customerId" INTEGER NOT NULL,
    "reference" VARCHAR(35) NOT NULL,
    "holder" VARCHAR(70) NOT NULL,
    "iban" VARCHAR(34) NOT NULL,
    "signedAt" DATE NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "revokedAt" TIMESTAMP(3),
    "createdById" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SepaMandate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SepaBatch" (
    "id" SERIAL NOT NULL,
    "number" VARCHAR(20) NOT NULL,
    "collectionDate" DATE NOT NULL,
    "status" "SepaBatchStatus" NOT NULL DEFAULT 'CREADA',
    "total" DECIMAL(12,2) NOT NULL,
    "count" INTEGER NOT NULL,
    "createdById" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "SepaBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SepaBatchItem" (
    "id" SERIAL NOT NULL,
    "batchId" INTEGER NOT NULL,
    "invoiceId" INTEGER NOT NULL,
    "mandateId" INTEGER NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "endToEndId" VARCHAR(35) NOT NULL,
    "sequence" VARCHAR(4) NOT NULL,
    "status" "SepaItemStatus" NOT NULL DEFAULT 'PENDIENTE',
    "paymentId" INTEGER,
    "returnReason" VARCHAR(300),

    CONSTRAINT "SepaBatchItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SepaMandate_reference_key" ON "SepaMandate"("reference");

-- CreateIndex
CREATE INDEX "SepaMandate_customerId_idx" ON "SepaMandate"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "SepaBatch_number_key" ON "SepaBatch"("number");

-- CreateIndex
CREATE UNIQUE INDEX "SepaBatchItem_paymentId_key" ON "SepaBatchItem"("paymentId");

-- CreateIndex
CREATE INDEX "SepaBatchItem_batchId_idx" ON "SepaBatchItem"("batchId");

-- CreateIndex
CREATE INDEX "SepaBatchItem_invoiceId_idx" ON "SepaBatchItem"("invoiceId");

-- CreateIndex
CREATE INDEX "SepaBatchItem_mandateId_idx" ON "SepaBatchItem"("mandateId");

-- AddForeignKey
ALTER TABLE "SepaMandate" ADD CONSTRAINT "SepaMandate_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SepaMandate" ADD CONSTRAINT "SepaMandate_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SepaBatch" ADD CONSTRAINT "SepaBatch_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SepaBatchItem" ADD CONSTRAINT "SepaBatchItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "SepaBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SepaBatchItem" ADD CONSTRAINT "SepaBatchItem_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SepaBatchItem" ADD CONSTRAINT "SepaBatchItem_mandateId_fkey" FOREIGN KEY ("mandateId") REFERENCES "SepaMandate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SepaBatchItem" ADD CONSTRAINT "SepaBatchItem_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
