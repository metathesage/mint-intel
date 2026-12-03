// Decode every captured fixture and print a compact report. Used to find where
// the decoder is wrong or incomplete against real accounts.
import { readFileSync, readdirSync } from "node:fs";
import { buildMintIntel } from "../src/lib/solana/powers.ts";

for (const file of readdirSync("fixtures/solana").filter((f) => f.endsWith(".json")).sort()) {
  const raw = JSON.parse(readFileSync(`fixtures/solana/${file}`, "utf8"));
  const bytes = new Uint8Array(Buffer.from(raw.dataBase64, "base64"));
  const report = buildMintIntel(bytes, { programId: raw.owner, slot: raw.slot ?? null });
  const names = report.extensions.map((e) => `${e.id}:${e.name}`).join(" ") || "(none)";
  const top = report.authorityRollup[0];
  console.log(`${file.padEnd(16)} ${String(bytes.length).padStart(4)}B ${report.verdict.kind.padEnd(20)} powers=${report.powers.length}`);
  console.log(`   exts: ${names}`);
  if (report.coverage.problems.length) console.log(`   problems: ${report.coverage.problems.join(" | ")}`);
  if (report.coverage.uncorroboratedIds.length) console.log(`   uncorroborated ids: ${report.coverage.uncorroboratedIds.join(",")}`);
  if (top) console.log(`   top key: ${top.authority.slice(0, 12)}… holds ${top.powerIds.length}`);
  for (const power of report.powers.slice(0, 4)) console.log(`     - ${power.id}${power.dormant ? " (dormant)" : ""}`);
}
