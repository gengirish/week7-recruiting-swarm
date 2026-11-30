/**
 * Renders fixtures/profiles/*.json into fixtures/resumes/<stem>.pdf using pdf-lib.
 * Run: npx tsx scripts/make-fixture-pdfs.ts
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "fs";
import { join, resolve } from "path";
import { CandidateProfileSchema, type CandidateProfile } from "../src/lib/types";

const ROOT = resolve(process.cwd());
const PROFILES_DIR = join(ROOT, "fixtures", "profiles");
const OUT_DIR = join(ROOT, "fixtures", "resumes");

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 54;
const TEXT_W = PAGE_W - MARGIN * 2;

type RGB = [number, number, number];

function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      line = candidate;
    } else {
      if (line) lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

async function render(p: CandidateProfile): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`${p.name} - Resume`);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let page: PDFPage = doc.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - MARGIN;

  const ensure = (needed: number) => {
    if (y - needed < MARGIN) {
      page = doc.addPage([PAGE_W, PAGE_H]);
      y = PAGE_H - MARGIN;
    }
  };

  const text = (
    s: string,
    o: { font?: PDFFont; size?: number; indent?: number; gap?: number; color?: RGB } = {},
  ) => {
    const font = o.font ?? regular;
    const size = o.size ?? 10.5;
    const indent = o.indent ?? 0;
    const [r, g, b] = o.color ?? [0.1, 0.1, 0.1];
    for (const l of wrap(s, font, size, TEXT_W - indent)) {
      ensure(size + 3);
      y -= size + 3;
      page.drawText(l, { x: MARGIN + indent, y, size, font, color: rgb(r, g, b) });
    }
    y -= o.gap ?? 0;
  };

  const heading = (s: string) => {
    ensure(34);
    y -= 12;
    text(s.toUpperCase(), { font: bold, size: 11.5, color: [0.1, 0.25, 0.5] });
    page.drawLine({
      start: { x: MARGIN, y: y - 2 },
      end: { x: PAGE_W - MARGIN, y: y - 2 },
      thickness: 0.7,
      color: rgb(0.1, 0.25, 0.5),
    });
    y -= 6;
  };

  text(p.name, { font: bold, size: 22, gap: 2 });
  text([p.email, p.phone, p.location].filter(Boolean).join("  |  "), {
    size: 10,
    color: [0.3, 0.3, 0.3],
  });

  heading("Summary");
  text(p.summary);

  heading("Skills");
  text(p.skills.join(", "));

  heading("Experience");
  for (const e of p.experience) {
    ensure(48);
    y -= 4;
    text(`${e.title} - ${e.company}`, { font: bold, size: 11 });
    text(`${e.startDate ?? ""} to ${e.endDate ?? "Present"}`, {
      size: 9.5,
      color: [0.4, 0.4, 0.4],
      gap: 2,
    });
    for (const h of e.highlights) text(`- ${h}`, { indent: 10, gap: 1 });
  }

  heading("Education");
  for (const ed of p.education) {
    text(`${[ed.degree, ed.field].filter(Boolean).join(" in ")}, ${ed.institution}`, {
      font: bold,
      size: 10.5,
    });
    text(`${ed.startYear ?? ""} - ${ed.endYear ?? ""}`, {
      size: 9.5,
      color: [0.4, 0.4, 0.4],
      gap: 2,
    });
  }

  return doc.save();
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const files = readdirSync(PROFILES_DIR).filter((f) => f.endsWith(".json"));
  for (const f of files) {
    const stem = f.replace(/\.json$/, "");
    const profile = CandidateProfileSchema.parse(JSON.parse(readFileSync(join(PROFILES_DIR, f), "utf8")));
    const bytes = await render(profile);
    writeFileSync(join(OUT_DIR, `${stem}.pdf`), bytes);
    console.log(`wrote fixtures/resumes/${stem}.pdf (${bytes.length} bytes)`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
