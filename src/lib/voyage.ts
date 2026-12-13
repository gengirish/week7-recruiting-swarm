import { isVoyageConfigured } from "@/lib/env";
import { recordFixtureUsage, recordUsage, type UsageContext } from "@/lib/usage";

export const EMBEDDING_DIM = 1024;
/** Model id sent to Voyage; also what gets stored beside each vector it produces. */
export const VOYAGE_MODEL = "voyage-3.5";
/** Tag for the hashed bag-of-words fallback. Bump the suffix if hashEmbed changes. */
export const OFFLINE_EMBEDDING_MODEL = "offline-hash-v1";
const BATCH = 128;
const ENDPOINT = "https://api.voyageai.com/v1/embeddings";

const STOPWORDS = new Set(
  "a an the and or of to in on for with at by from as is are was were be been being this that these those it its we you our your they their i he she his her not no but if then than so such into over under about across per via will can may have has had do does did".split(
    " ",
  ),
);

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Deterministic hashed bag-of-words embedding. 1024 dims, L2-normalised. */
export function hashEmbed(text: string): number[] {
  const vec = new Array<number>(EMBEDDING_DIM).fill(0);
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ""))
    .filter((t) => t.length > 0 && !STOPWORDS.has(t));
  for (const t of tokens) {
    vec[fnv1a(t) % EMBEDDING_DIM] += 1;
  }
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm);
  if (norm === 0) {
    vec[0] = 1;
    return vec;
  }
  return vec.map((v) => v / norm);
}

/** The model embed() would use right now. Vectors from different models must never be compared. */
export function currentEmbeddingModel(): string {
  return isVoyageConfigured() ? VOYAGE_MODEL : OFFLINE_EMBEDDING_MODEL;
}

export async function embed(texts: string[], inputType: "document" | "query", usage?: UsageContext): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (!isVoyageConfigured()) {
    await recordFixtureUsage(usage, "EMBED");
    return texts.map(hashEmbed);
  }

  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const input = texts.slice(i, i + BATCH);
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${process.env.VOYAGE_API_KEY}`,
      },
      body: JSON.stringify({
        model: VOYAGE_MODEL,
        input,
        input_type: inputType,
        output_dimension: EMBEDDING_DIM,
      }),
    });
    if (!res.ok) {
      throw new Error(`Voyage embeddings failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
    }
    const json = (await res.json()) as { data: { embedding: number[]; index: number }[]; usage?: { total_tokens?: number } };
    // Charged as soon as the response is in, before it is checked. Voyage reports one total, kept as input.
    if (usage) {
      await recordUsage(usage, {
        operation: "EMBED",
        model: VOYAGE_MODEL,
        inputTokens: json.usage?.total_tokens ?? 0,
        outputTokens: 0,
        requestId: crypto.randomUUID(),
      });
    }
    const sorted = [...json.data].sort((a, b) => a.index - b.index);
    if (sorted.length !== input.length) throw new Error("Voyage returned wrong number of embeddings");
    for (const d of sorted) out.push(d.embedding);
  }
  return out;
}
