import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { EMBEDDING_DIM } from "@/lib/voyage";

type Table = "Job" | "Candidate";
const TABLES: readonly Table[] = ["Job", "Candidate"];

function ident(table: Table) {
  if (!TABLES.includes(table)) throw new Error(`Invalid table: ${String(table)}`);
  return Prisma.raw(`"${table}"`);
}

export function toVectorLiteral(vec: number[]): string {
  if (vec.length !== EMBEDDING_DIM) {
    throw new Error(`Embedding must have ${EMBEDDING_DIM} dims, got ${vec.length}`);
  }
  for (const v of vec) {
    if (!Number.isFinite(v)) throw new Error("Embedding contains a non-finite value");
  }
  return `[${vec.join(",")}]`;
}

/** Writes the vector and the model that produced it in one UPDATE, so they can never disagree. */
export async function setEmbedding(table: Table, id: string, vec: number[], model: string): Promise<void> {
  const literal = toVectorLiteral(vec);
  await prisma.$executeRaw`UPDATE ${ident(table)} SET "embedding" = ${literal}::vector, "embeddingModel" = ${model} WHERE "id" = ${id}`;
}

/** Stored model of a row's embedding; null if the row or embedding is missing, or the model is unknown (legacy). */
export async function embeddingModelOf(table: Table, id: string): Promise<string | null> {
  const rows = await prisma.$queryRaw<{ model: string | null }[]>`
    SELECT "embeddingModel" AS model FROM ${ident(table)} WHERE "id" = ${id} AND "embedding" IS NOT NULL`;
  return rows[0]?.model ?? null;
}

export async function hasEmbedding(table: Table, id: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ ok: boolean }[]>`
    SELECT ("embedding" IS NOT NULL) AS ok FROM ${ident(table)} WHERE "id" = ${id}`;
  return rows[0]?.ok === true;
}

/**
 * Cosine between the candidate and job vectors, only when both came from the same known model.
 * Equality on a NULL model is never true, so unknown (legacy) models yield no row.
 */
export async function cosineFit(applicationId: string): Promise<{ cosine: number; model: string } | null> {
  const rows = await prisma.$queryRaw<{ cosine: number | null; model: string }[]>`
    SELECT 1 - (c."embedding" <=> j."embedding") AS cosine, c."embeddingModel" AS model
    FROM "Application" a
    JOIN "Candidate" c ON c."id" = a."candidateId"
    JOIN "Job" j ON j."id" = a."jobId"
    WHERE a."id" = ${applicationId}
      AND c."embedding" IS NOT NULL AND j."embedding" IS NOT NULL
      AND c."embeddingModel" IS NOT NULL AND c."embeddingModel" = j."embeddingModel"`;
  const row = rows[0];
  if (!row || row.cosine == null) return null;
  return { cosine: Number(row.cosine), model: row.model };
}

export async function rankCandidates(
  jobId: string,
  limit = 50,
): Promise<{ candidateId: string; cosine: number }[]> {
  const lim = Math.max(1, Math.min(1000, Math.floor(limit)));
  const rows = await prisma.$queryRaw<{ candidateId: string; cosine: number }[]>`
    SELECT c."id" AS "candidateId", 1 - (c."embedding" <=> j."embedding") AS cosine
    FROM "Job" j
    JOIN "Application" a ON a."jobId" = j."id"
    JOIN "Candidate" c ON c."id" = a."candidateId"
    WHERE j."id" = ${jobId} AND c."embedding" IS NOT NULL AND j."embedding" IS NOT NULL
      AND c."embeddingModel" IS NOT NULL AND c."embeddingModel" = j."embeddingModel"
    ORDER BY c."embedding" <=> j."embedding" ASC
    LIMIT ${lim}`;
  return rows.map((r) => ({ candidateId: r.candidateId, cosine: Number(r.cosine) }));
}
