import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { get, put } from "@vercel/blob";
import { isBlobConfigured } from "@/lib/env";
import { logEvent } from "@/lib/log";

export const UPLOAD_DIR = path.join(process.cwd(), ".uploads");

const safeName = (name: string) => name.replace(/[^A-Za-z0-9._-]/g, "_").slice(-120) || "resume.pdf";

/**
 * Stores a resume PDF. Resumes are personal data, so Blob objects are private: they are never
 * linked directly and are served only through the authenticated /api/resumes/[candidateId] route.
 * Without Blob credentials (local dev) files go to .uploads/ — never on Vercel, whose filesystem is read-only.
 */
export async function storeResume(name: string, bytes: Uint8Array): Promise<{ url: string }> {
  const id = randomUUID();
  const clean = safeName(name);
  if (isBlobConfigured()) {
    const blob = await put(`resumes/${id}-${clean}`, Buffer.from(bytes), {
      access: "private",
      contentType: "application/pdf",
    });
    logEvent("blob", "stored", { pathname: blob.pathname });
    return { url: blob.url };
  }
  if (process.env.VERCEL) {
    throw new Error("No Blob credentials (BLOB_STORE_ID or BLOB_READ_WRITE_TOKEN): connect a Vercel Blob store to this project");
  }
  await mkdir(UPLOAD_DIR, { recursive: true });
  const file = `${id}-${clean}`;
  await writeFile(/*turbopackIgnore: true*/ path.join(UPLOAD_DIR, file), bytes);
  logEvent("blob", "stored-local", { file });
  return { url: `local:${file}` };
}

/** Resolves a local file name to a safe absolute path inside .uploads, or null (path-traversal guard). */
export function localResumePath(file: string): string | null {
  if (!file || file !== path.basename(file) || file.includes("..")) return null;
  const full = path.join(UPLOAD_DIR, file);
  return full.startsWith(UPLOAD_DIR + path.sep) ? full : null;
}

export async function loadResume(url: string): Promise<Uint8Array> {
  if (url.startsWith("local:")) {
    const full = localResumePath(url.slice("local:".length));
    if (!full) throw new Error("Invalid local resume reference");
    return new Uint8Array(await readFile(/*turbopackIgnore: true*/ full));
  }
  const res = await get(url, { access: "private" });
  if (!res || res.statusCode !== 200) throw new Error("Resume not found in Blob store");
  return new Uint8Array(await new Response(res.stream).arrayBuffer());
}

/** Browser URL for a candidate's resume; always the authenticated, ownership-checked route. */
export function resumeHref(candidateId: string): string {
  return `/api/resumes/${encodeURIComponent(candidateId)}`;
}
