# mint-intel

**What can this token's issuer still do to your balance?**

A zero-dependency decoder for SPL Token and Token-2022 mint accounts on Solana.
Give it raw account bytes; it gives you a list of **powers** — who can mint, freeze,
move or burn a holder's balance, install a transfer hook, raise the transfer fee, or
rename the asset — with the slot the account was read at.

It does not ask a risk provider for an opinion, and it does not return a safety score.

## Try it live

**https://www.pnthr.xyz/solana** — a free Solana spotlight built on this decoder: live
network stats, trending Solana tokens, Solana news, an account inspector, and Mint
Intel. No login, no wallet, no API key for the person using it.

Decode a mint yourself:

```
GET https://www.pnthr.xyz/api/solana/mint?mint=2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo
```

The response includes `powers`, `authorityRollup`, `coverage`, and the slot the account
was read at. `RETAINED_POWERS` / `NO_RETAINED_POWERS` / `INCOMPLETE_READ`, never a
safety rating.

## Why it exists

Most token "risk" output is a third party's parse of the same account, rendered as
booleans. Three things get lost:

- **Dormant powers.** A transfer hook whose `programId` is empty but whose authority is
  set reads as "no hook" in JSON. It actually means *no hook runs today, and this key
  can install one whenever it chooses*. This library reports it as `DORMANT`.
- **Single-key concentration.** Per-extension booleans hide the fact that one key can
  hold mint, freeze, permanent-delegate, fee-config, hook and metadata powers at once.
  The per-key rollup makes that explicit.
- **Dishonest success.** Unknown extension ids, truncated tables, trailing bytes,
  duplicate ids, or a decode that disagrees with the provider's parser must never
  produce a clean reading. Here they produce `INCOMPLETE_READ`.

## Verified against mainnet

The corpus in `fixtures/solana/` is **61 real captured mainnet accounts** plus **30
annotated synthetic adversarial accounts**, every one pinned by sha256 in
`fixtures/solana/manifest.json` (91 entries). It includes PYUSD (866 B, Token-2022),
USDC and JitoSOL (82 B), an active-transfer-hook mint, permanent-delegate mints,
transfer-fee mints, and revoked-authority pump-launched mints. Rebuild it with
`npm run corpus`.

From those accounts, this library reports:

- **PYUSD** — 11 powers, of which **one key (`2apBGMsS…`) holds ten**, including a
  permanent delegate and a dormant transfer hook;
- **USDC** — exactly `mint-supply` and `freeze-accounts`, no extensions;
- **revoked-authority pump mints** — `NO_RETAINED_POWERS`, on a complete read.

**21 tests pass**, including manifest integrity (every fixture's bytes re-hashed against
the pinned sha256) and a recorded-verdict assertion for each of the 30 adversarial
vectors: unknown and duplicate extension ids, truncated records, trailing bytes, a
1,030-record table, default-frozen state, non-transferable, dormant and active hooks,
and a fee scheduled to rise at a future epoch.

## Use

```bash
npm test          # decode the whole real corpus + adversarial vectors
npm run report    # print a per-account decode of every fixture
```

```ts
import { buildMintIntel } from "mint-intel";

const report = buildMintIntel(rawAccountBytes, {
  programId: owner,       // the account's owner program
  slot: contextSlot,      // required for a reproducible reading
});

console.log(report.verdict.headline);
console.log(report.powers.map((p) => p.statement));
```

`docs/SPEC-TOKEN22.md` specifies the layout, both pubkey option encodings, the coverage
rules and the verdict semantics, so a third party can implement a conforming decoder
and run the same vectors.

## Honesty rules baked in

- Base-layout authorities use `COption<Pubkey>`; extension payloads use
  `OptionalNonZeroPubkey`. They are never read with the same routine.
- `observedOnMainnet` marks extension ids actually decoded from real fixtures. Ids
  known only from documentation are reported as uncorroborated and lower confidence to
  `partial` rather than pretending to be proven.
- `NO_RETAINED_POWERS` is only emitted on a complete read.
- Issuer-controlled assets (USDC, PYUSD) have powers downgraded to informational, never
  hidden: a regulated issuer's administrative powers are documented features, not an
  accusation.

## Status and provenance

Extracted from the PNTHR repository (`feat/solana-mint-intel`, commit `a58587e`), where
it also serves the ungated `/solana` page and `GET /api/solana/mint`. Apache-2.0.

Not yet done: the Rust twin, a fuzz harness, an npm/crates.io publish, and a compiled
build. The package currently ships TypeScript source and runs on Node's native type
stripping (Node >= 22.6).

Not financial advice, and not a substitute for manual review.
