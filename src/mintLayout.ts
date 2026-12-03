/* SPL Token / Token-2022 mint account layout, decoded from raw bytes.
 *
 * Verified against mainnet fixtures in fixtures/solana/ (PYUSD 866 B, USDC 82 B,
 * JitoSOL 82 B). The extension table is CONTIGUOUS: each record is
 * u16 type LE + u16 length LE + payload, with NO alignment padding, and the walk
 * must terminate exactly at the end of the account or it is not a clean read.
 *
 * Base mint (82 bytes):
 *   0..4    COption<Pubkey> tag for mint authority (u32 LE; 0 = None, 1 = Some)
 *   4..36   mint authority pubkey
 *   36..44  supply (u64 LE)
 *   44      decimals (u8)
 *   45      isInitialized (u8 bool)
 *   46..50  COption<Pubkey> tag for freeze authority
 *   50..82  freeze authority pubkey
 * Extended accounts then carry padding to byte 165, an account-type discriminator
 * at 165 (1 = Mint, 2 = Account), and the extension table from 166.
 */

import { base58Encode } from "./base58.ts";

export const MINT_BASE_LEN = 82;
export const EXTENSIONS_OFFSET = 166;
export const ACCOUNT_TYPE_OFFSET = 165;
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export const MAX_EXTENSION_RECORDS = 1024;

export type BaseMint = {
  mintAuthority: string | null;
  supplyRaw: string;
  supplyUi: string;
  decimals: number;
  isInitialized: boolean;
  freezeAuthority: string | null;
};

export type TlvEntry = {
  offset: number;
  type: number;
  length: number;
  data: Uint8Array;
};

export type ExtensionWalk = {
  accountType: number | null;
  entries: TlvEntry[];
  endOffset: number;
  trailingBytes: number;
  complete: boolean;
  problem: string | null;
};

function readCOptionPubkey(bytes: Uint8Array, tagOffset: number): { tag: number; key: string | null } {
  const tag = new DataView(bytes.buffer, bytes.byteOffset + tagOffset, 4).getUint32(0, true);
  const key = bytes.subarray(tagOffset + 4, tagOffset + 36);
  return { tag, key: tag === 1 ? base58Encode(key) : null };
}

export function toUiAmount(raw: bigint, decimals: number): string {
  const base = BigInt(10) ** BigInt(decimals);
  const whole = raw / base;
  const frac = raw % base;
  if (frac === BigInt(0)) return whole.toString();
  const padded = frac.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${whole}.${padded}`;
}

export function decodeBaseMint(bytes: Uint8Array): BaseMint {
  if (bytes.length < MINT_BASE_LEN) {
    throw new Error(`mint account is ${bytes.length} bytes, base layout needs ${MINT_BASE_LEN}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const mintAuthority = readCOptionPubkey(bytes, 0);
  const supply = view.getBigUint64(36, true);
  const decimals = view.getUint8(44);
  const freezeAuthority = readCOptionPubkey(bytes, 46);
  return {
    mintAuthority: mintAuthority.key,
    supplyRaw: supply.toString(),
    supplyUi: toUiAmount(supply, decimals),
    decimals,
    isInitialized: view.getUint8(45) === 1,
    freezeAuthority: freezeAuthority.key,
  };
}

/* Extensions use OptionalNonZeroPubkey: 32 bytes, all-zero meaning None. This is a
   different encoding from the base layout's 4-byte COption tag, and mixing them up
   silently invents or loses authorities. */
export function readOptionalNonZeroPubkey(data: Uint8Array, offset = 0): string | null {
  if (data.length < offset + 32) return null;
  const key = data.subarray(offset, offset + 32);
  if (key.every((b) => b === 0)) return null;
  return base58Encode(key);
}

export function walkExtensions(bytes: Uint8Array): ExtensionWalk {
  if (bytes.length === MINT_BASE_LEN) {
    return { accountType: null, entries: [], endOffset: MINT_BASE_LEN, trailingBytes: 0, complete: true, problem: null };
  }
  if (bytes.length < EXTENSIONS_OFFSET) {
    return {
      accountType: null,
      entries: [],
      endOffset: bytes.length,
      trailingBytes: 0,
      complete: false,
      problem: `extended account of ${bytes.length} bytes is too short to hold a discriminator and table`,
    };
  }

  const accountType = bytes[ACCOUNT_TYPE_OFFSET];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries: TlvEntry[] = [];
  let offset = EXTENSIONS_OFFSET;
  let problem: string | null = null;

  while (offset + 4 <= bytes.length) {
    const type = view.getUint16(offset, true);
    const length = view.getUint16(offset + 2, true);
    if (type === 0 && length === 0) {
      offset += 4;
      break;
    }
    const end = offset + 4 + length;
    if (end > bytes.length) {
      problem = `extension ${type} at ${offset} declares ${length} bytes but only ${bytes.length - offset - 4} remain`;
      offset = bytes.length;
      break;
    }
    entries.push({ offset, type, length, data: bytes.subarray(offset + 4, end) });
    offset = end;
    if (entries.length >= MAX_EXTENSION_RECORDS) {
      problem = `more than ${MAX_EXTENSION_RECORDS} extension records; refusing to keep walking`;
      break;
    }
  }

  const trailingBytes = bytes.length - offset;
  return {
    accountType,
    entries,
    endOffset: offset,
    trailingBytes,
    complete: problem === null && trailingBytes === 0,
    problem: problem ?? (trailingBytes > 0 ? `${trailingBytes} unread trailing bytes` : null),
  };
}
