import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { base58Decode, base58Encode } from "../src/base58.ts";
import { decodeBaseMint, walkExtensions, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../src/mintLayout.ts";
import { buildMintIntel } from "../src/powers.ts";

type Fixture = { name: string; mint: string; owner: string; dataBase64: string; dataLen: number };

function fixture(name: string): { raw: Fixture; bytes: Uint8Array } {
  const raw = JSON.parse(readFileSync(`fixtures/solana/${name}.json`, "utf8")) as Fixture;
  return { raw, bytes: new Uint8Array(Buffer.from(raw.dataBase64, "base64")) };
}

test("base58 round-trips real Solana addresses and rejects bad input", () => {
  const addresses = [
    "So11111111111111111111111111111111111111112",
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",
    TOKEN_PROGRAM_ID,
    TOKEN_2022_PROGRAM_ID,
  ];
  for (const address of addresses) {
    const decoded = base58Decode(address);
    assert.equal(decoded.length, 32, `${address} should decode to 32 bytes`);
    assert.equal(base58Encode(decoded), address, "encode(decode(x)) must be identity");
  }
  assert.throws(() => base58Decode("0OIl"), /invalid base58/);
  assert.equal(base58Encode(new Uint8Array(0)), "");
});

test("base mint layout decodes both plain SPL and Token-2022 fixtures", () => {
  const usdc = decodeBaseMint(fixture("usdc").bytes);
  assert.equal(usdc.decimals, 6);
  assert.equal(usdc.isInitialized, true);
  assert.ok(usdc.mintAuthority, "USDC retains a mint authority");
  assert.ok(usdc.freezeAuthority, "USDC retains a freeze authority");

  const pyusd = decodeBaseMint(fixture("pyusd").bytes);
  assert.equal(pyusd.decimals, 6);
  assert.equal(pyusd.supplyUi.includes("."), true);
  assert.throws(() => decodeBaseMint(new Uint8Array(10)), /base layout needs 82/);
});

test("PYUSD extension table walks to exactly eight entries ending at 866", () => {
  const { bytes } = fixture("pyusd");
  assert.equal(bytes.length, 866);
  const walk = walkExtensions(bytes);
  assert.equal(walk.accountType, 1, "discriminator at 165 marks a Mint");
  assert.deepEqual(walk.entries.map((e) => e.type), [3, 12, 1, 4, 16, 14, 18, 19]);
  assert.deepEqual(walk.entries.map((e) => e.length), [32, 32, 108, 65, 129, 64, 64, 174]);
  assert.equal(walk.endOffset, 866);
  assert.equal(walk.trailingBytes, 0);
  assert.equal(walk.complete, true);
});

test("PYUSD powers include permanent delegate and the DORMANT transfer hook", () => {
  const { bytes } = fixture("pyusd");
  const report = buildMintIntel(bytes, { programId: TOKEN_2022_PROGRAM_ID, slot: 476049294 });

  assert.equal(report.coverage.complete, true);
  assert.equal(report.verdict.kind, "RETAINED_POWERS");

  const ids = report.powers.map((p) => p.id);
  assert.ok(ids.includes("permanent-delegate"), "permanent delegate must be reported");
  assert.ok(ids.includes("transfer-hook-dormant"), "dormant hook must not read as 'no hook'");

  const dormant = report.powers.find((p) => p.id === "transfer-hook-dormant");
  assert.equal(dormant?.dormant, true);
  assert.equal(dormant?.severity, "high");

  const metadata = report.extensions.find((e) => e.name === "tokenMetadata")?.fields as { name?: string; symbol?: string; uri?: string };
  assert.equal(metadata.name, "PayPal USD");
  assert.equal(metadata.symbol, "PYUSD");
  assert.ok(String(metadata.uri).endsWith("pyusd_metadata.json"));

  const top = report.authorityRollup[0];
  assert.ok(top, "an authority rollup is produced");
  assert.equal(top.powerIds.length, 10, "one key holds ten powers on PYUSD");
  assert.equal(top.singleKeyConcentration, true);
  assert.equal(report.verdict.headline.includes("One key"), true);
});

test("a plain SPL mint never invents extension powers", () => {
  const report = buildMintIntel(fixture("usdc").bytes, { programId: TOKEN_PROGRAM_ID });
  assert.equal(report.extensions.length, 0);
  assert.equal(report.coverage.complete, true);
  const ids = report.powers.map((p) => p.id);
  assert.deepEqual(ids.sort(), ["freeze-accounts", "mint-supply"]);
  assert.equal(ids.includes("permanent-delegate"), false);
});

test("a truncated account yields INCOMPLETE_READ, never a clean verdict", () => {
  const { bytes } = fixture("pyusd");
  const truncated = bytes.subarray(0, 400);
  const report = buildMintIntel(truncated, { programId: TOKEN_2022_PROGRAM_ID });
  assert.equal(report.coverage.complete, false);
  assert.equal(report.verdict.kind, "INCOMPLETE_READ");
  assert.ok(report.coverage.problems.length > 0);
});

test("an unknown extension id blocks a clean reading", () => {
  const bytes = new Uint8Array(166 + 4 + 4);
  bytes[165] = 1;
  new DataView(bytes.buffer).setUint16(166, 250, true);
  new DataView(bytes.buffer).setUint16(168, 4, true);
  const report = buildMintIntel(bytes, { programId: TOKEN_2022_PROGRAM_ID });
  assert.deepEqual(report.coverage.unknownIds, [250]);
  assert.equal(report.verdict.kind, "INCOMPLETE_READ");
});

test("no retained powers is only claimed on a complete read", () => {
  const empty = new Uint8Array(82);
  empty[45] = 1;
  const report = buildMintIntel(empty, { programId: TOKEN_PROGRAM_ID });
  assert.equal(report.powers.length, 0);
  assert.equal(report.coverage.complete, true);
  assert.equal(report.verdict.kind, "NO_RETAINED_POWERS");
  assert.ok(report.verdict.note.includes("not a safety rating"));
});
