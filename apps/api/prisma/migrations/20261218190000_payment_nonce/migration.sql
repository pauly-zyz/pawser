-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "paymentNonce" TEXT NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "Payment_paymentNonce_key" ON "Payment"("paymentNonce");

