/**
 * Pure normalizer for architecture decision records (ADRs).
 * Counts recorded decisions over time as a judgment signal.
 */
import { UNASSIGNED_AREA } from "./signals.mjs";

const DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})/;

/**
 * @param {{ relPath: string, text: string, mtime?: Date }} file
 * @param {{ area?: string }} ctx
 */
export function normalizeAdr(file, ctx = {}) {
  const filename = file.relPath.split("/").pop() ?? file.relPath;
  const heading = file.text.match(/^#\s+(.+)$/m)?.[1]?.trim();
  const dateMatch = filename.match(DATE_PREFIX);
  const opened = dateMatch
    ? new Date(`${dateMatch[1]}T00:00:00Z`)
    : file.mtime ?? null;

  return {
    source: "adr",
    event_type: "decision",
    dedupe_key: `adr:${file.relPath}`,
    title: heading ?? filename.replace(/\.md$/, ""),
    repo: "adr",
    url: file.relPath,
    opened_at: opened ? opened.toISOString() : null,
    area: ctx.area || UNASSIGNED_AREA,
  };
}

/** Skip index and template files. */
export function isAdrFile(filename) {
  if (!filename.endsWith(".md")) return false;
  const lowered = filename.toLowerCase();
  return lowered !== "readme.md" && !lowered.startsWith("template");
}
