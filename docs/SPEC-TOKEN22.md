# SPEC-TOKEN22 v0.1 — decoding an SPL Token / Token-2022 mint from raw bytes

Status: implemented by `src/lib/solana/*` and tested by `tests/solana-*.test.ts`.
Purpose: a third party should be able to write a conforming decoder from this document
alone and pass the same vectors.

The output of a conforming decoder is a **list of retained powers**, not a safety score.

## 1. Scope

In scope: the mint account, its base layout, its Token-2022 extension table, and the
translation of every authority found there into a capability statement.

Out of scope: token *accounts* (as opposed to mints), holder concentration, liquidity,
LP locking, prices, and any judgement about whether a power will be used. Those belong
to other layers; indexed third-party signals are never substituted for a local decode.

## 2. Identifying a mint

| owner program | id | meaning |
|---|---|---|
| SPL Token | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` | base layout only |
| Token-2022 | `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb` | base layout + extension table |

An account owned by anything else is **not a mint** and must not be decoded as one
(the API answers 422). A base58 address that does not decode to exactly 32 bytes, or
whose re-encoding differs from the input, is invalid (400).

## 3. Base layout — 82 bytes

| offset | size | field | encoding |
|---|---|---|---|
| 0 | 4 | mint authority option tag | u32 LE; 0 = none, 1 = some |
| 4 | 32 | mint authority | pubkey |
| 36 | 8 | supply | u64 LE, base units |
| 44 | 1 | decimals | u8 |
| 45 | 1 | isInitialized | u8, 1 = true |
| 46 | 4 | freeze authority option tag | u32 LE |
| 50 | 32 | freeze authority | pubkey |

`supply` is rendered as `supplyUi = supply / 10^decimals` using integer arithmetic on
the raw u64. Never through a float.

An 82-byte account has no extension table.

## 4. The extension table

For accounts longer than 82 bytes:

- bytes `82..165` are padding;
- byte **165** is the account-type discriminator (`1` = Mint);
- the table starts at byte **166**.

Each record is:

```
u16  extension type   (little endian)
u16  payload length   (little endian, bytes)
u8[] payload          (exactly `length` bytes)
```

**Records are contiguous. There is no alignment padding between them.** The next record
begins immediately after the previous payload. A walk is only clean if it ends exactly
at the end of the account; any leftover bytes are an incomplete read.

A record of `type = 0, length = 0` is treated as an end marker if present. Its absence
is normal: PYUSD's table ends at the account end with no terminator.

Hard limits a conforming decoder must enforce:

- a record whose declared length exceeds the remaining bytes → incomplete read;
- more than **1024** records → refuse to continue, incomplete read;
- an unrecognized extension type id → incomplete read (never "unknown = harmless");
- the same extension id twice → malformed mint, incomplete read.

## 5. Two different pubkey option encodings

Confusing these silently invents or drops authorities.

| where | encoding | none is |
|---|---|---|
| base layout authorities | `COption<Pubkey>` = u32 tag + 32 bytes | tag = 0 |
| extension payloads | `OptionalNonZeroPubkey` = 32 bytes | all 32 bytes zero |

## 6. Decoded extensions

`observed` below means the id was decoded from a real mainnet account in
`fixtures/solana/` during development and its length matched the struct arithmetic.
Anything else is reported as **uncorroborated** and lowers read confidence to `partial`.

| id | name | payload | observed |
|---|---|---|---|
| 1 | transferFeeConfig | 108 B: authority 32, withdrawWithheld 32, withheldAmount u64, older {epoch u64, maxFee u64, bps u16}, newer {same} | yes |
| 3 | mintCloseAuthority | 32 B: closeAuthority | yes |
| 4 | confidentialTransferMint | 65 B: authority 32, autoApprove bool 1, auditorElgamal 32 | yes |
| 6 | defaultAccountState | 1 B: 0 uninit, 1 initialized, 2 frozen | documented |
| 9 | nonTransferable | 0 B | documented |
| 12 | permanentDelegate | 32 B: delegate | yes |
| 14 | transferHook | 64 B: authority 32, programId 32 | yes |
| 16 | confidentialTransferFeeConfig | 129 B: authority 32, harvestToMint bool 1, withdrawElgamal 32, withheld 64 | yes |
| 18 | metadataPointer | 64 B: authority 32, metadataAddress 32 | yes |
| 19 | tokenMetadata | variable: updateAuthority 32, mint 32, then three `u32 length + UTF-8` strings (name, symbol, uri), then additionalMetadata count u32 | yes |

Other ids are recognized by name only and reported as present without field decoding.

**The fee schedule is not a single number.** `newerTransferFee` applies from its epoch;
a 0 bps reading today says nothing about the rate after that epoch. A conforming report
must include the schedule, not just the current figure.

**A transfer hook with an all-zero `programId` is not "no hook".** If the authority is
set, the correct reading is *dormant*: no hook runs now, and the authority can install
one later. Reporting this as "no hook" is a conformance failure.

## 7. Coverage and verdicts

`coverage.complete` requires all of:

- the table walk ended exactly at the account end, with no trailing bytes;
- no unrecognized extension ids;
- no payload decode errors;
- no duplicate extension ids;
- the local decode agrees with the provider's parsed view on supply, decimals, mint
  authority and freeze authority.

`coverage.confidence` is `low` when incomplete, `partial` when complete but some
present ids are uncorroborated (see §6), and `high` otherwise.

| verdict | when |
|---|---|
| `RETAINED_POWERS` | complete read and at least one power |
| `NO_RETAINED_POWERS` | complete read and zero powers |
| `INCOMPLETE_READ` | any condition in §7 fails |

Every verdict carries the note that this is a capability list, not a safety rating, and
that absence of powers is not evidence of safety. Recognized issuer-controlled assets
(e.g. USDC, PYUSD) have their powers downgraded to informational severity, never hidden.

## 8. Conformance requirements

A conforming implementation must:

1. decode §3 and §4 from raw bytes without an SDK;
2. keep the two option encodings in §5 distinct;
3. report the dormant transfer-hook case explicitly;
4. refuse to emit `NO_RETAINED_POWERS` on an incomplete read;
5. include the slot (or equivalent context) the account was read at;
6. pass every vector in `tests/solana-corpus.test.ts`, including the adversarial ones.

## 9. Reproducing the evidence

```bash
node scripts/solana-capture.mjs          # capture real accounts into fixtures/solana/
node scripts/solana-discover.mjs         # find mints by first extension id
node scripts/solana-report-fixtures.mjs  # decode every fixture
node --test tests/solana-mint.test.ts tests/solana-corpus.test.ts
```

Fixtures store raw base64 bytes, owner, slot, and the provider's parsed view, so a
reviewer can re-decode offline and compare against the RPC without trusting this repo.
