-- Records which model produced each embedding, so vectors from different models are never compared.
-- Existing rows stay NULL (unknown) and are re-embedded the next time the pipeline scores against them.
ALTER TABLE "Job" ADD COLUMN "embeddingModel" TEXT;
ALTER TABLE "Candidate" ADD COLUMN "embeddingModel" TEXT;
