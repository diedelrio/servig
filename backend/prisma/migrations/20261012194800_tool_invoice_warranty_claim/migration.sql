-- AlterTable
ALTER TABLE "PublicRequest" ADD COLUMN     "inWarranty" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "invoiceFilename" VARCHAR(150),
ADD COLUMN     "invoiceKey" TEXT,
ADD COLUMN     "invoiceMime" VARCHAR(80),
ADD COLUMN     "invoiceSize" INTEGER,
ADD COLUMN     "purchaseDate" DATE;

-- AlterTable
ALTER TABLE "Repair" ADD COLUMN     "warrantyClaimed" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "ToolInvoice" (
    "id" SERIAL NOT NULL,
    "toolId" INTEGER NOT NULL,
    "filename" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "uploadedById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ToolInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ToolInvoice_toolId_key" ON "ToolInvoice"("toolId");

-- CreateIndex
CREATE UNIQUE INDEX "ToolInvoice_storageKey_key" ON "ToolInvoice"("storageKey");

-- AddForeignKey
ALTER TABLE "ToolInvoice" ADD CONSTRAINT "ToolInvoice_toolId_fkey" FOREIGN KEY ("toolId") REFERENCES "Tool"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolInvoice" ADD CONSTRAINT "ToolInvoice_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
