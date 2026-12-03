/* Token-2022 extension registry and payload decoders.
 *
 * `observedOnMainnet` is the honesty flag. An extension id is only marked true if it
 * was decoded from a real account held in fixtures/solana/ during development and its
 * declared length matched the struct arithmetic below. Everything else is marked
 * false, and the report surfaces that fact instead of letting an uncorroborated id
 * pass as understood.
 *
 * Mainnet-verified so far (PYUSD, 866 bytes): 1, 3, 4, 12, 14, 16, 18, 19.
 */

import { readOptionalNonZeroPubkey } from "./mintLayout.ts";

export type DecodedExtension = {
  id: number;
  name: string;
  observedOnMainnet: boolean;
  fields: Record<string, unknown>;
};

type Spec = {
  name: string;
  observedOnMainnet: boolean;
  decode?: (data: Uint8Array) => Record<string, unknown>;
};

const u8 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset + o, 1).getUint8(0);
const u16 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset + o, 2).getUint16(0, true);
const u32 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset + o, 4).getUint32(0, true);
const u64 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset + o, 8).getBigUint64(0, true).toString();
const bool = (d: Uint8Array, o: number) => u8(d, o) === 1;

/* length-prefixed UTF-8 string, as used by tokenMetadata */
function readString(d: Uint8Array, offset: number): { value: string; next: number } {
  const len = u32(d, offset);
  const start = offset + 4;
  const value = new TextDecoder().decode(d.subarray(start, start + len));
  return { value, next: start + len };
}

export const EXTENSIONS: Record<number, Spec> = {
  1: {
    name: "transferFeeConfig",
    observedOnMainnet: true,
    /* 32 + 32 + 8 + (8 + 8 + 2) * 2 = 108 bytes, matching mainnet exactly. */
    decode: (d) => ({
      transferFeeConfigAuthority: readOptionalNonZeroPubkey(d, 0),
      withdrawWithheldAuthority: readOptionalNonZeroPubkey(d, 32),
      withheldAmount: u64(d, 64),
      olderTransferFee: { epoch: u64(d, 72), maximumFee: u64(d, 80), transferFeeBasisPoints: u16(d, 88) },
      newerTransferFee: { epoch: u64(d, 90), maximumFee: u64(d, 98), transferFeeBasisPoints: u16(d, 106) },
    }),
  },
  2: { name: "transferFeeAmount", observedOnMainnet: false },
  3: {
    name: "mintCloseAuthority",
    observedOnMainnet: true,
    decode: (d) => ({ closeAuthority: readOptionalNonZeroPubkey(d, 0) }),
  },
  4: {
    name: "confidentialTransferMint",
    observedOnMainnet: true,
    /* 32 + 1 + 32 = 65 bytes. */
    decode: (d) => ({
      authority: readOptionalNonZeroPubkey(d, 0),
      autoApproveNewAccounts: bool(d, 32),
      auditorElgamalPubkey: readOptionalNonZeroPubkey(d, 33),
    }),
  },
  5: { name: "confidentialTransferAccount", observedOnMainnet: false },
  6: {
    name: "defaultAccountState",
    observedOnMainnet: false,
    decode: (d) => ({ state: ["uninitialized", "initialized", "frozen"][u8(d, 0)] ?? `unknown(${u8(d, 0)})` }),
  },
  7: { name: "immutableOwner", observedOnMainnet: false },
  8: { name: "memoTransfer", observedOnMainnet: false, decode: (d) => ({ requireMemo: bool(d, 0) }) },
  9: { name: "nonTransferable", observedOnMainnet: false },
  10: { name: "interestBearingConfig", observedOnMainnet: false },
  11: { name: "cpiGuard", observedOnMainnet: false },
  12: {
    name: "permanentDelegate",
    observedOnMainnet: true,
    decode: (d) => ({ delegate: readOptionalNonZeroPubkey(d, 0) }),
  },
  13: { name: "nonTransferableAccount", observedOnMainnet: false },
  14: {
    name: "transferHook",
    observedOnMainnet: true,
    /* authority + programId, each OptionalNonZeroPubkey: 64 bytes. A zero programId
       means no hook runs, while the authority can still install one later. */
    decode: (d) => ({
      authority: readOptionalNonZeroPubkey(d, 0),
      programId: readOptionalNonZeroPubkey(d, 32),
    }),
  },
  15: { name: "transferHookAccount", observedOnMainnet: false },
  16: {
    name: "confidentialTransferFeeConfig",
    observedOnMainnet: true,
    /* 32 + 1 + 32 + 64 = 129 bytes. */
    decode: (d) => ({
      authority: readOptionalNonZeroPubkey(d, 0),
      harvestToMintEnabled: bool(d, 32),
      withdrawWithheldAuthorityElgamalPubkey: readOptionalNonZeroPubkey(d, 33),
      withheldAmountBytes: 64,
    }),
  },
  17: { name: "confidentialTransferFeeAmount", observedOnMainnet: false },
  18: {
    name: "metadataPointer",
    observedOnMainnet: true,
    decode: (d) => ({
      authority: readOptionalNonZeroPubkey(d, 0),
      metadataAddress: readOptionalNonZeroPubkey(d, 32),
    }),
  },
  19: {
    name: "tokenMetadata",
    observedOnMainnet: true,
    decode: (d) => {
      const name = readString(d, 64);
      const symbol = readString(d, name.next);
      const uri = readString(d, symbol.next);
      return {
        updateAuthority: readOptionalNonZeroPubkey(d, 0),
        mint: readOptionalNonZeroPubkey(d, 32),
        name: name.value,
        symbol: symbol.value,
        uri: uri.value,
        additionalMetadataCount: uri.next + 4 <= d.length ? u32(d, uri.next) : null,
      };
    },
  },
};

export function decodeExtension(id: number, data: Uint8Array): DecodedExtension {
  const spec = EXTENSIONS[id];
  if (!spec) {
    return { id, name: `unknownExtension(${id})`, observedOnMainnet: false, fields: { unrecognized: true, bytes: data.length } };
  }
  if (!spec.decode) return { id, name: spec.name, observedOnMainnet: spec.observedOnMainnet, fields: { present: true, bytes: data.length } };
  try {
    return { id, name: spec.name, observedOnMainnet: spec.observedOnMainnet, fields: spec.decode(data) };
  } catch (error) {
    return {
      id,
      name: spec.name,
      observedOnMainnet: spec.observedOnMainnet,
      fields: { decodeError: error instanceof Error ? error.message : "decode failed", bytes: data.length },
    };
  }
}
