// Build the conformance corpus: real mainnet mints + synthetic adversarial
// accounts, and a manifest pinning every fixture by sha256.
// Run: node build-corpus.mjs
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { base58Encode } from "./src/base58.ts";
import { buildMintIntel } from "./src/powers.ts";

const T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const SPL = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

function keyFrom(path) {
  try {
    const env = readFileSync(path, "utf8");
    return /HELIUS_API_KEY=(.+)/.exec(env)?.[1]?.trim() || null;
  } catch {
    return null;
  }
}
const KEY = keyFrom(".env") || keyFrom("../grokpanther/.env");
const RPC = KEY ? `https://mainnet.helius-rpc.com/?api-key=${KEY}` : "https://api.mainnet-beta.solana.com";

async function rpc(method, params) {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(25000),
  });
  const json = await res.json();
  if (json.error) throw new Error(json.error.message || "rpc error");
  return json.result;
}

async function dexscreener(path) {
  try {
    const res = await fetch(`https://api.dexscreener.com/${path}`, { signal: AbortSignal.timeout(12000) });
    if (!res.ok) return [];
    const list = await res.json();
    return (Array.isArray(list) ? list : []).filter((t) => t.chainId === "solana" && t.tokenAddress).map((t) => t.tokenAddress);
  } catch {
    return [];
  }
}

/* ---------- 1. collect candidates ---------- */

const known = [
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "So11111111111111111111111111111111111111112", // wSOL
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", // JitoSOL
  "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", // BONK
  "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", // JUP
];

const candidates = new Set(known);
for (const mint of await dexscreener("token-profiles/latest/v1")) candidates.add(mint);
for (const mint of await dexscreener("token-boosts/latest/v1")) candidates.add(mint);

// Targeted: mints whose FIRST extension is each id we care about.
for (const id of [1, 3, 4, 6, 9, 12, 14, 16, 18, 19]) {
  try {
    const result = await rpc("getProgramAccountsV2", [
      T22,
      {
        encoding: "base64",
        dataSlice: { offset: 0, length: 0 },
        limit: 3,
        filters: [{ memcmp: { offset: 166, bytes: base58Encode(Uint8Array.from([id, 0])) } }],
      },
    ]);
    for (const item of result?.accounts ?? []) candidates.add(item.pubkey);
  } catch (error) {
    console.log(`discovery for extension ${id} skipped: ${error.message}`);
  }
}

const mints = [...candidates].slice(0, 70);
console.log(`candidates: ${mints.length}`);

/* ---------- 2. capture real accounts ---------- */

mkdirSync("fixtures/solana/adversarial", { recursive: true });
const captured = [];

for (let i = 0; i < mints.length; i += 40) {
  const batch = mints.slice(i, i + 40);
  let rawResult, parsedResult;
  try {
    rawResult = await rpc("getMultipleAccounts", [batch, { encoding: "base64", commitment: "confirmed" }]);
    parsedResult = await rpc("getMultipleAccounts", [batch, { encoding: "jsonParsed", commitment: "confirmed" }]);
  } catch (error) {
    console.log(`batch ${i} failed: ${error.message}`);
    continue;
  }

  batch.forEach((mint, index) => {
    const value = rawResult.value?.[index];
    if (!value) return;
    if (value.owner !== T22 && value.owner !== SPL) return;
    const bytes = Buffer.from(value.data[0], "base64");
    if (bytes.length < 82) return;
    const info = parsedResult.value?.[index]?.data?.parsed?.info ?? {};
    const record = {
      name: mint.slice(0, 8),
      mint,
      owner: value.owner,
      slot: rawResult.context?.slot ?? null,
      capturedAt: new Date().toISOString(),
      dataLen: bytes.length,
      dataBase64: bytes.toString("base64"),
      parsedExtensions: (info.extensions ?? []).map((e) => e.extension),
      kind: "mainnet",
    };
    const file = `fixtures/solana/${mint.slice(0, 8)}.json`;
    writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
    captured.push({ file, mint, bytes });
  });
}
console.log(`mainnet fixtures written: ${captured.length}`);

/* ---------- 3. synthetic adversarial accounts ---------- */

function account(entries) {
  const head = new Uint8Array(166);
  head[45] = 1;
  head[165] = 1;
  const chunks = [head];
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

const KEY32 = new Uint8Array(32).fill(7);
const fee = new Uint8Array(108);
fee.set(KEY32, 0);
new DataView(fee.buffer).setBigUint64(90, BigInt(999), true);
new DataView(fee.buffer).setBigUint64(98, BigInt(1000), true);
new DataView(fee.buffer).setUint16(106, 500, true);

const base82 = new Uint8Array(82);
base82[45] = 1;

const cases = [
  { name: "unknown-extension-id", defect: "unrecognized extension id 250 must fail closed", bytes: account([{ type: 250, data: KEY32 }]) },
  { name: "unknown-extension-id-high", defect: "unrecognized extension id 999 must fail closed", bytes: account([{ type: 999, data: KEY32 }]) },
  { name: "duplicate-extension", defect: "same extension id twice is a malformed mint", bytes: account([{ type: 12, data: KEY32 }, { type: 12, data: KEY32 }]) },
  { name: "duplicate-metadata", defect: "duplicate tokenMetadata is malformed", bytes: account([{ type: 19, data: KEY32 }, { type: 19, data: KEY32 }]) },
  { name: "truncated-record", defect: "record length exceeds remaining bytes", bytes: account([{ type: 12, data: KEY32 }]).subarray(0, 190) },
  { name: "trailing-bytes", defect: "three unread bytes after the last record", bytes: (() => { const b = account([{ type: 12, data: KEY32 }]); const o = new Uint8Array(b.length + 3); o.set(b, 0); return o; })() },
  { name: "record-count-cap", defect: "1030 records must be refused rather than walked forever", bytes: account(Array.from({ length: 1030 }, () => ({ type: 9 }))) },
  { name: "permanent-delegate", defect: "delegate can move or burn any holder's balance", bytes: account([{ type: 12, data: KEY32 }]) },
  { name: "non-transferable", defect: "non-transferable mint cannot be sold by construction", bytes: account([{ type: 9 }]) },
  { name: "default-frozen", defect: "new token accounts start frozen", bytes: account([{ type: 6, data: Uint8Array.from([2]) }]) },
  { name: "default-initialized", defect: "default initialized state is not a freeze power", bytes: account([{ type: 6, data: Uint8Array.from([1]) }]) },
  { name: "fee-step-up", defect: "fee authority with a scheduled 500 bps rise at epoch 999", bytes: account([{ type: 1, data: fee }]) },
  { name: "dormant-transfer-hook", defect: "authority set, programId zero: dormant, not absent", bytes: account([{ type: 14, data: KEY32 }]) },
  { name: "active-transfer-hook", defect: "live hook program with an authority that can replace it", bytes: account([{ type: 14, data: (() => { const d = new Uint8Array(64); d.set(KEY32, 0); d.set(KEY32, 32); return d; })() }]) },
  { name: "mint-close-authority", defect: "mint can be closed by its close authority", bytes: account([{ type: 3, data: KEY32 }]) },
  { name: "confidential-mint", defect: "confidential transfer mint with auto-approve enabled", bytes: account([{ type: 4, data: (() => { const d = new Uint8Array(65); d.set(KEY32, 0); d[32] = 1; return d; })() }]) },
  { name: "confidential-fee-config", defect: "confidential transfer fee config with harvest enabled", bytes: account([{ type: 16, data: (() => { const d = new Uint8Array(129); d.set(KEY32, 0); d[32] = 1; return d; })() }]) },
  { name: "metadata-pointer", defect: "metadata pointer authority can repoint metadata", bytes: account([{ type: 18, data: (() => { const d = new Uint8Array(64); d.set(KEY32, 0); d.set(KEY32, 32); return d; })() }]) },
  { name: "plain-spl-no-authorities", defect: "82-byte mint with every authority revoked", bytes: base82 },
  { name: "plain-spl-short", defect: "buffer shorter than the 82-byte base layout", bytes: new Uint8Array(40) },
  { name: "extended-too-short", defect: "extended account too short to hold a discriminator", bytes: new Uint8Array(100) },
  { name: "empty-extension-table", defect: "extended mint with no extensions at all", bytes: account([]) },
  { name: "zero-length-extension", defect: "zero-length nonTransferable entry is valid", bytes: account([{ type: 9 }]) },
  { name: "delegate-and-nontransferable", defect: "permanent delegate combined with non-transferable", bytes: account([{ type: 12, data: KEY32 }, { type: 9 }]) },
  { name: "hook-then-delegate", defect: "dormant hook followed by permanent delegate", bytes: account([{ type: 14, data: KEY32 }, { type: 12, data: KEY32 }]) },
  { name: "terminator-record", defect: "explicit 0/0 terminator record ends the table", bytes: (() => { const b = account([{ type: 12, data: KEY32 }]); const o = new Uint8Array(b.length + 4); o.set(b, 0); return o; })() },
  { name: "metadata-truncated-string", defect: "tokenMetadata with a string length past the payload", bytes: account([{ type: 19, data: (() => { const d = new Uint8Array(72); d.set(KEY32, 0); d.set(KEY32, 32); new DataView(d.buffer).setUint32(64, 500, true); return d; })() }]) },
  { name: "many-valid-extensions", defect: "several valid extensions in sequence", bytes: account([{ type: 12, data: KEY32 }, { type: 18, data: new Uint8Array(64) }, { type: 3, data: KEY32 }]) },
  { name: "delegate-zero-key", defect: "permanent delegate revoked (all-zero key) is not a power", bytes: account([{ type: 12, data: new Uint8Array(32) }]) },
  { name: "hook-zero-authority", defect: "hook with zero authority and zero program is inert", bytes: account([{ type: 14, data: new Uint8Array(64) }]) },
];

const adversarial = [];
for (const item of cases) {
  const bytes = item.bytes;
  let expectedVerdict = "RETAINED_POWERS";
  try {
    const report = buildMintIntel(bytes, { programId: T22 });
    expectedVerdict = report.verdict.kind;
  } catch {
    expectedVerdict = "DECODE_ERROR";
  }
  const file = `fixtures/solana/adversarial/${item.name}.json`;
  writeFileSync(file, JSON.stringify({
    name: item.name,
    kind: "synthetic",
    defect: item.defect,
    owner: T22,
    dataLen: bytes.length,
    dataBase64: Buffer.from(bytes).toString("base64"),
    expectedVerdict,
  }, null, 2) + "\n");
  adversarial.push({ file, bytes, expectedVerdict });
}
console.log(`adversarial fixtures written: ${adversarial.length}`);

/* ---------- 4. manifest ---------- */

const entries = [];
for (const { file, mint, bytes } of captured) {
  entries.push({
    file,
    kind: "mainnet",
    mint,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
  });
}
for (const { file, bytes, expectedVerdict } of adversarial) {
  const raw = JSON.parse(readFileSync(file, "utf8"));
  entries.push({
    file,
    kind: "synthetic",
    defect: raw.defect,
    expectedVerdict,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
  });
}

writeFileSync("fixtures/solana/manifest.json", JSON.stringify({
  version: 1,
  generatedAt: new Date().toISOString(),
  mainnet: entries.filter((e) => e.kind === "mainnet").length,
  synthetic: entries.filter((e) => e.kind === "synthetic").length,
  total: entries.length,
  fixtures: entries,
}, null, 2) + "\n");

console.log(`manifest: ${entries.length} fixtures pinned by sha256`);
