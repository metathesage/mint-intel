// Capture real mint accounts as decoder fixtures (raw bytes + slot + parsed view).
import { readFileSync, writeFileSync } from "node:fs";

const env = readFileSync(".env", "utf8");
const key = /HELIUS_API_KEY=(.+)/.exec(env)?.[1]?.trim();
const RPC = key ? `https://mainnet.helius-rpc.com/?api-key=${key}` : "https://api.mainnet-beta.solana.com";

const MINTS = [
  "12AR5yihid9wxUHDf5xKqLpPkRX4nyaSKiAD7LXmLBu",
  "12J6fSpv4j7Xtzjh8BharHY9aSJCBsMgycJsDTdCjHJ",
  "12Sdtqt8NVYFPJEWfZw3rUG9jrBAUWCs6ayE1CVZhnn",
  "13DBaBGmfTRdSgkgEW2ES8LN8oJ4NGHb6zc4sofdwJR",
  "14WRJpoCjQTavGHvzbVhYn2AaZhpzfq6rNvXmswHHoP",
  "4XNiK6ksyPFijG6DWHFunWFMHTMRaQURM7XrrEEapump",
  "2XgHMjRwzTh7ywiqVuVS7MY6Fp9xVdnfgcnQoSfGshot",
];

async function rpc(method, params) {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(20000),
  });
  const json = await res.json();
  if (json.error) throw new Error(json.error.message || "rpc error");
  return json.result;
}

for (const mint of MINTS) {
  try {
    const raw = await rpc("getAccountInfo", [mint, { encoding: "base64", commitment: "confirmed" }]);
    const parsed = await rpc("getAccountInfo", [mint, { encoding: "jsonParsed", commitment: "confirmed" }]);
    if (!raw.value) { console.log("MISSING " + mint); continue; }
    const bytes = Buffer.from(raw.value.data[0], "base64");
    const info = parsed.value?.data?.parsed?.info ?? {};
    const meta = (info.extensions ?? []).find((e) => e.extension === "tokenMetadata")?.state ?? {};
    const record = {
      name: meta.name ?? info.name ?? mint.slice(0, 8),
      symbol: meta.symbol ?? null,
      mint,
      owner: raw.value.owner,
      slot: raw.context?.slot ?? null,
      parsedSlot: parsed.context?.slot ?? null,
      capturedAt: new Date().toISOString(),
      dataLen: bytes.length,
      dataBase64: bytes.toString("base64"),
      parsedExtensions: (info.extensions ?? []).map((e) => e.extension),
      mintAuthority: info.mintAuthority ?? null,
      freezeAuthority: info.freezeAuthority ?? null,
      supply: info.supply ?? null,
      decimals: info.decimals ?? null,
    };
    const file = `fixtures/solana/${mint.slice(0, 8)}.json`;
    writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
    console.log("OK " + file + "  len=" + bytes.length + "  exts=" + record.parsedExtensions.join(","));
  } catch (error) {
    console.log("FAIL " + mint + "  " + (error instanceof Error ? error.message : "error"));
  }
}
