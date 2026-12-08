import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { buildMintIntel } from "../src/powers.ts";

type ManifestEntry = {
  file: string;
  kind: "mainnet" | "synthetic";
  sha256: string;
  bytes: number;
  expectedVerdict?: string;
  defect?: string;
};

const manifest = JSON.parse(readFileSync("fixtures/solana/manifest.json", "utf8")) as {
  mainnet: number;
  synthetic: number;
  total: number;
  fixtures: ManifestEntry[];
};

function bytesOf(entry: ManifestEntry): Uint8Array {
  const raw = JSON.parse(readFileSync(entry.file, "utf8"));
  return new Uint8Array(Buffer.from(raw.dataBase64, "base64"));
}

test("manifest meets the M1 corpus targets", () => {
  assert.ok(manifest.mainnet >= 50, `expected >= 50 mainnet fixtures, have ${manifest.mainnet}`);
  assert.ok(manifest.synthetic >= 30, `expected >= 30 synthetic fixtures, have ${manifest.synthetic}`);
  assert.equal(manifest.total, manifest.fixtures.length);
});

test("every fixture's bytes hash to the value pinned in the manifest", () => {
  for (const entry of manifest.fixtures) {
    const bytes = bytesOf(entry);
    assert.equal(bytes.length, entry.bytes, `${entry.file}: length drift`);
    const digest = createHash("sha256").update(bytes).digest("hex");
    assert.equal(digest, entry.sha256, `${entry.file}: sha256 does not match the manifest`);
  }
});

test("every synthetic vector produces the verdict recorded for it", () => {
  const synthetic = manifest.fixtures.filter((entry) => entry.kind === "synthetic");
  assert.ok(synthetic.length >= 30);
  for (const entry of synthetic) {
    const bytes = bytesOf(entry);
    if (entry.expectedVerdict === "DECODE_ERROR") {
      assert.throws(() => buildMintIntel(bytes, { programId: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" }), `${entry.file}: should refuse to decode`);
      continue;
    }
    const report = buildMintIntel(bytes, { programId: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" });
    assert.equal(report.verdict.kind, entry.expectedVerdict, `${entry.file}: ${entry.defect}`);
  }
});

test("every mainnet fixture decodes with no unknown ids and no decode errors", () => {
  for (const entry of manifest.fixtures.filter((item) => item.kind === "mainnet")) {
    const bytes = bytesOf(entry);
    const raw = JSON.parse(readFileSync(entry.file, "utf8"));
    const report = buildMintIntel(bytes, { programId: raw.owner });
    assert.deepEqual(report.coverage.unknownIds, [], `${entry.file}: unknown ids`);
    for (const ext of report.extensions) {
      assert.equal(ext.fields.decodeError, undefined, `${entry.file}: ${ext.name} failed to decode`);
    }
  }
});
