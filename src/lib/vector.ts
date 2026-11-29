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

export async function setEmbedding(table: Table, id: string, vec: number[]): Promise<void> {
  const literal = toVectorLiteral(vec);
  await prisma.$executeRaw`UPDATE ${ident(table)} SET "embedding" = ${literal}::vector WHERE "id" = ${id}`;
}

export async function hasEmbedding(table: Table, id: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ ok: boolean }[]>`
    SELECT ("embedding" IS NOT NULL) AS ok FROM ${ident(table)} WHERE "id" = ${id}`;
  return rows[0]?.ok === true;
}

export async function cosineFit(applicationId: string): Promise<number | null> {
  const rows = await prisma.$queryRaw<{ cosine: number | null }[]>`
    SELECT 1 - (c."embedding" <=> j."embedding") AS cosine
    FROM "Application" a
    JOIN "Candidate" c ON c."id" = a."candidateId"
    JOIN "Job" j ON j."id" = a."jobId"
    WHERE a."id" = ${applicationId}
      AND c."embedding" IS NOT NULL AND j."embedding" IS NOT NULL`;
  const v = rows[0]?.cosine;
  return v == null ? null : Number(v);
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
    ORDER BY c."embedding" <=> j."embedding" ASC
    LIMIT ${lim}`;
  return rows.map((r) => ({ candidateId: r.candidateId, cosine: Number(r.cosine) }));
}
