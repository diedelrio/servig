-- AlterTable
ALTER TABLE "PurchaseInvoice" ADD COLUMN     "docKey" VARCHAR(120),
ADD COLUMN     "docMime" VARCHAR(40),
ADD COLUMN     "docName" VARCHAR(150),
ADD COLUMN     "docSize" INTEGER;

