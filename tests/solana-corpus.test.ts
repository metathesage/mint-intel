import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { buildMintIntel } from "../src/powers.ts";
import { walkExtensions } from "../src/mintLayout.ts";

/* ---------- real mainnet corpus ---------- */

function decodeFixture(file: string) {
  const raw = JSON.parse(readFileSync(`fixtures/solana/${file}`, "utf8"));
  const bytes = new Uint8Array(Buffer.from(raw.dataBase64, "base64"));
  return { raw, bytes, report: buildMintIntel(bytes, { programId: raw.owner, slot: raw.slot ?? null }) };
}

test("every captured real account decodes completely with no unknown ids", () => {
  const files = readdirSync("fixtures/solana").filter((f) => f.endsWith(".json") && f !== "manifest.json");
  assert.ok(files.length >= 10, `expected a real corpus, found ${files.length} fixtures`);
  for (const file of files) {
    const { bytes, report } = decodeFixture(file);
    assert.equal(walkExtensions(bytes).endOffset, bytes.length, `${file}: table must end at account end`);
    assert.equal(report.coverage.complete, true, `${file}: ${report.coverage.problems.join(" | ")}`);
    assert.deepEqual(report.coverage.unknownIds, [], `${file}: unknown ids`);
    for (const ext of report.extensions) {
      assert.equal(ext.fields.decodeError, undefined, `${file}: ${ext.name} failed to decode`);
    }
  }
});

test("real accounts produce the powers they actually carry", () => {
  assert.ok(decodeFixture("pyusd.json").report.powers.some((p) => p.id === "transfer-hook-dormant"));
  assert.ok(decodeFixture("12AR5yih.json").report.powers.some((p) => p.id === "transfer-hook-active"));
  assert.ok(decodeFixture("12J6fSpv.json").report.powers.some((p) => p.id === "permanent-delegate"));
  for (const file of ["2XgHMjRw.json", "4XNiK6ks.json"]) {
    const { report } = decodeFixture(file);
    assert.equal(report.verdict.kind, "NO_RETAINED_POWERS", `${file}: revoked-authority mint`);
    assert.equal(report.powers.length, 0);
  }
});

/* ---------- synthetic adversarial corpus ---------- */

function account(entries: { type: number; data?: Uint8Array }[]): Uint8Array {
  const head = new Uint8Array(166);
  head[45] = 1; // initialized
  head[165] = 1; // AccountType::Mint
  const chunks: Uint8Array[] = [head];
  let total = 166;
  for (const entry of entries) {
    const data = entry.data ?? new Uint8Array(0);
    const record = new Uint8Array(4 + data.length);
    new DataView(record.buffer).setUint16(0, entry.type, true);
    new DataView(record.buffer).setUint16(2, data.length, true);
    record.set(data, 4);
    chunks.push(record);
    total += record.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

const OWNER = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const KEY = new Uint8Array(32).fill(7);

test("adversarial: permanent delegate and non-transferable are both surfaced", () => {
  const report = buildMintIntel(account([{ type: 12, data: KEY }, { type: 9 }]), { programId: OWNER });
  const ids = report.powers.map((p) => p.id);
  assert.ok(ids.includes("permanent-delegate"));
  assert.ok(ids.includes("non-transferable"));
  assert.equal(report.coverage.complete, true);
  assert.equal(report.coverage.confidence, "partial", "id 9 is documented but not mainnet-verified here");
});

test("adversarial: default-frozen account state is a power, not a footnote", () => {
  const report = buildMintIntel(account([{ type: 6, data: Uint8Array.from([2]) }]), { programId: OWNER });
  assert.ok(report.powers.some((p) => p.id === "default-frozen"));
});

test("adversarial: a fee that steps up at a future epoch is reported with its schedule", () => {
  const fee = new Uint8Array(108);
  fee.set(KEY, 0);
  const view = new DataView(fee.buffer);
  view.setBigUint64(90, BigInt(999), true); // newer epoch
  view.setBigUint64(98, BigInt(1000), true); // newer maximum fee
  view.setUint16(106, 500, true); // newer bps
  const report = buildMintIntel(account([{ type: 1, data: fee }]), { programId: OWNER });
  const power = report.powers.find((p) => p.id === "transfer-fee-config");
  assert.ok(power, "fee authority must be reported");
  assert.ok(power.statement.includes("500"), power.statement);
  assert.ok(power.statement.includes("999"), power.statement);
});

test("adversarial: unknown extension id blocks a clean reading", () => {
  const report = buildMintIntel(account([{ type: 250, data: KEY }]), { programId: OWNER });
  assert.deepEqual(report.coverage.unknownIds, [250]);
  assert.equal(report.verdict.kind, "INCOMPLETE_READ");
});

test("adversarial: duplicate extension ids are treated as malformed", () => {
  const report = buildMintIntel(account([{ type: 12, data: KEY }, { type: 12, data: KEY }]), { programId: OWNER });
  assert.equal(report.verdict.kind, "INCOMPLETE_READ");
  assert.ok(report.coverage.problems.some((p) => p.includes("more than once")));
});

test("adversarial: truncated record and trailing bytes both fail closed", () => {
  const whole = account([{ type: 12, data: KEY }]);
  const truncated = buildMintIntel(whole.subarray(0, whole.length - 4), { programId: OWNER });
  assert.equal(truncated.verdict.kind, "INCOMPLETE_READ");

  const padded = new Uint8Array(whole.length + 3);
  padded.set(whole, 0);
  const trailing = buildMintIntel(padded, { programId: OWNER });
  assert.equal(trailing.coverage.complete, false);
  assert.ok(trailing.coverage.problems.some((p) => p.includes("trailing")));
});

test("adversarial: an absurd record count is refused rather than walked forever", () => {
  const entries = Array.from({ length: 1030 }, () => ({ type: 9 }));
  const report = buildMintIntel(account(entries), { programId: OWNER });
  assert.equal(report.verdict.kind, "INCOMPLETE_READ");
  assert.ok(report.coverage.problems.some((p) => p.includes("refusing to keep walking")));
});
