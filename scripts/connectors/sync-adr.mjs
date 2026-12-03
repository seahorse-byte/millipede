#!/usr/bin/env node
/**
 * Mirror architecture decision records from a local directory (default docs/adr).
 * Local-only: reads files, posts decision events. No network calls.
 *
 * Config: config/team-sources.json → adr.dir (repo-relative), adr.area
 */
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { resolve, relative } from "node:path";
import { loadEnv, envOr, REPO_ROOT } from "./lib/env.mjs";
import { loadTeamSources } from "./lib/config.mjs";
import { postEvent } from "./lib/ingest.mjs";
import { refreshTeamBrain } from "./lib/brain.mjs";
import { warnIfPipelineDown } from "./lib/pipeline.mjs";
import { isAdrFile, normalizeAdr } from "./lib/normalize-adr.mjs";

loadEnv();

const dryRun = process.argv.includes("--dry-run");

async function main() {
  const sources = loadTeamSources();
  const adrConfig = sources.adr ?? {};
  const dir = resolve(REPO_ROOT, adrConfig.dir ?? "docs/adr");

  console.log(`ADR sync → ${envOr("INGESTION_URL", "http://127.0.0.1:8081")}/webhooks/github`);
  console.log(`Directory: ${relative(REPO_ROOT, dir) || "."}`);
  if (dryRun) console.log("(dry-run — no POSTs)");

  if (!existsSync(dir)) {
    console.warn("ADR directory not found — nothing to sync.");
    return;
  }

  let posted = 0;
  for (const filename of readdirSync(dir)) {
    if (!isAdrFile(filename)) continue;
    const full = resolve(dir, filename);
    const payload = normalizeAdr(
      {
        relPath: relative(REPO_ROOT, full),
        text: readFileSync(full, "utf8"),
        mtime: statSync(full).mtime,
      },
      { area: adrConfig.area },
    );
    await postEvent(payload, { dryRun });
    posted++;
    console.log(`  ✓ ${filename}`);
  }

  console.log(`\nDone. Posted ${posted} decision record(s).`);
  warnIfPipelineDown({ posted, dryRun });
  if (!dryRun && posted > 0) {
    await refreshTeamBrain();
  }
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
