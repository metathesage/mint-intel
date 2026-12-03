/* Turn a decoded mint into a list of POWERS, not a risk score.
 *
 * Design rule: this module never says a token is safe. It says who can do what to
 * whose balance, and it refuses to produce a clean reading when the account was not
 * fully understood (unknown extension ids, truncated table, trailing bytes).
 */

import {
  decodeBaseMint,
  walkExtensions,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  type BaseMint,
} from "./mintLayout.ts";
import { decodeExtension, EXTENSIONS, type DecodedExtension } from "./extensions.ts";

export type Severity = "critical" | "high" | "medium" | "low" | "info";

export type Power = {
  id: string;
  source: string;
  authority: string | null;
  severity: Severity;
  statement: string;
  dormant: boolean;
};

export type MintIntelReport = {
  schema: "pnthr.mint-intel/0.1";
  program: { id: string; label: "spl-token" | "token-2022" | "other" };
  slot: number | null;
  base: BaseMint;
  extensions: DecodedExtension[];
  coverage: {
    complete: boolean;
    confidence: "high" | "partial" | "low";
    problems: string[];
    unknownIds: number[];
    uncorroboratedIds: number[];
  };
  powers: Power[];
  authorityRollup: { authority: string; powerIds: string[]; singleKeyConcentration: boolean }[];
  recognizedIssuer: string | null;
  verdict: { kind: "RETAINED_POWERS" | "NO_RETAINED_POWERS" | "INCOMPLETE_READ"; headline: string; note: string };
};

const NOTE =
  "A list of retained capabilities, not a safety rating. Revoked authorities are omitted. " +
  "Absence of powers here is not evidence that a token is safe, and presence of powers is not " +
  "evidence of malicious intent - regulated issuers hold several of them by design.";

export function buildMintIntel(
  bytes: Uint8Array,
  options: { programId: string; slot?: number | null; recognizedIssuer?: string | null; treatPowersAsInformational?: boolean } ,
): MintIntelReport {
  const base = decodeBaseMint(bytes);
  const walk = walkExtensions(bytes);
  const extensions = walk.entries.map((entry) => decodeExtension(entry.type, entry.data));

  const label = options.programId === TOKEN_2022_PROGRAM_ID ? "token-2022" : options.programId === TOKEN_PROGRAM_ID ? "spl-token" : "other";
  const informational = options.treatPowersAsInformational === true;
  const powers: Power[] = [];
  const add = (power: Omit<Power, "dormant"> & { dormant?: boolean }) => {
    powers.push({
      ...power,
      severity: informational ? "info" : power.severity,
      dormant: power.dormant ?? false,
    });
  };

  if (base.mintAuthority) {
    add({ id: "mint-supply", source: "base.mintAuthority", authority: base.mintAuthority, severity: "high", statement: `${base.mintAuthority} can mint more supply, diluting every holder. Current supply ${base.supplyUi}.` });
  }
  if (base.freezeAuthority) {
    add({ id: "freeze-accounts", source: "base.freezeAuthority", authority: base.freezeAuthority, severity: "high", statement: `${base.freezeAuthority} can freeze any holder's token account, blocking transfers in or out.` });
  }

  type FeeSchedule = { epoch?: string; maximumFee?: string; transferFeeBasisPoints?: number };
  type Fields = {
    delegate?: string | null;
    authority?: string | null;
    programId?: string | null;
    closeAuthority?: string | null;
    updateAuthority?: string | null;
    transferFeeConfigAuthority?: string | null;
    withdrawWithheldAuthority?: string | null;
    newerTransferFee?: FeeSchedule;
    olderTransferFee?: FeeSchedule;
    state?: string;
    autoApproveNewAccounts?: boolean;
    name?: string;
    symbol?: string;
  };

  for (const ext of extensions) {
    const f = ext.fields as Fields;
    switch (ext.name) {
      case "permanentDelegate":
        if (f.delegate) add({ id: "permanent-delegate", source: ext.name, authority: f.delegate, severity: "critical", statement: `${f.delegate} is a permanent delegate: it can move or burn tokens out of ANY holder's account without that holder's signature. A holder cannot revoke this.` });
        break;
      case "transferHook": {
        if (f.programId) {
          add({ id: "transfer-hook-active", source: ext.name, authority: f.authority ?? f.programId, severity: "high", statement: `Every transfer executes program ${f.programId}. That program can reject a transfer, which can make the token unsellable for chosen accounts.` });
          if (f.authority) add({ id: "transfer-hook-authority", source: ext.name, authority: f.authority, severity: "high", statement: `${f.authority} can replace the transfer-hook program, changing transfer behaviour after purchase.` });
        } else if (f.authority) {
          add({ id: "transfer-hook-dormant", source: ext.name, authority: f.authority, severity: "high", dormant: true, statement: `No transfer hook runs today (programId is empty), but ${f.authority} retains the authority to install one at any time. "No hook" and "hook authority set but unused" look identical in a JSON summary.` });
        }
        break;
      }
      case "transferFeeConfig": {
        const newer = f.newerTransferFee;
        const older = f.olderTransferFee;
        if (f.transferFeeConfigAuthority) {
          add({ id: "transfer-fee-config", source: ext.name, authority: f.transferFeeConfigAuthority, severity: "high", statement: `${f.transferFeeConfigAuthority} can change the protocol-level transfer fee. Scheduled newer rate ${newer?.transferFeeBasisPoints ?? "?"} bps from epoch ${newer?.epoch ?? "?"}, cap ${newer?.maximumFee ?? "?"} base units; previous rate ${older?.transferFeeBasisPoints ?? "?"} bps. A 0 bps reading today is not evidence the fee stays 0.` });
        }
        if (f.withdrawWithheldAuthority) {
          add({ id: "withdraw-withheld", source: ext.name, authority: f.withdrawWithheldAuthority, severity: "medium", statement: `${f.withdrawWithheldAuthority} can withdraw withheld transfer fees from any token account holding them.` });
        }
        break;
      }
      case "defaultAccountState":
        if (f.state === "frozen") add({ id: "default-frozen", source: ext.name, authority: base.freezeAuthority, severity: "high", statement: "New token accounts are created frozen. The freeze authority must thaw each one, so the issuer decides who may trade." });
        break;
      case "nonTransferable":
        add({ id: "non-transferable", source: ext.name, authority: null, severity: "critical", statement: "This mint is non-transferable: tokens cannot be moved or sold by anyone. This is by construction, not by market condition." });
        break;
      case "mintCloseAuthority":
        if (f.closeAuthority) add({ id: "mint-close", source: ext.name, authority: f.closeAuthority, severity: "medium", statement: `${f.closeAuthority} can close the mint account itself.` });
        break;
      case "metadataPointer":
        if (f.authority) add({ id: "metadata-pointer", source: ext.name, authority: f.authority, severity: "low", statement: `${f.authority} can repoint where this token's metadata is read from.` });
        break;
      case "tokenMetadata":
        if (f.updateAuthority) add({ id: "metadata-update", source: ext.name, authority: f.updateAuthority, severity: "low", statement: `${f.updateAuthority} can change this token's name, symbol and metadata URI (currently "${f.name ?? "?"}" / ${f.symbol ?? "?"}).` });
        break;
      case "confidentialTransferMint":
        if (f.authority) add({ id: "confidential-transfer", source: ext.name, authority: f.authority, severity: "info", statement: `${f.authority} controls confidential transfers; amounts and balances can be hidden from public view. Auto-approve new accounts: ${f.autoApproveNewAccounts}.` });
        break;
      case "confidentialTransferFeeConfig":
        if (f.authority) add({ id: "confidential-fee", source: ext.name, authority: f.authority, severity: "info", statement: `${f.authority} controls confidential transfer fee handling.` });
        break;
      default:
        break;
    }
  }

  const problems: string[] = [];
  if (walk.problem) problems.push(walk.problem);
  if (options.programId !== TOKEN_2022_PROGRAM_ID && extensions.length > 0) problems.push("account carries extensions but is not owned by the Token-2022 program");
  const unknownIds = extensions.filter((e) => !(e.id in EXTENSIONS)).map((e) => e.id);
  const seen = new Map<number, number>();
  for (const ext of extensions) seen.set(ext.id, (seen.get(ext.id) ?? 0) + 1);
  const duplicateIds = [...seen.entries()].filter(([, count]) => count > 1).map(([id]) => id);
  if (duplicateIds.length) problems.push(`extension ids present more than once (malformed mint): ${duplicateIds.join(", ")}`);
  const uncorroboratedIds = extensions.filter((e) => e.id in EXTENSIONS && !e.observedOnMainnet).map((e) => e.id);
  if (unknownIds.length) problems.push(`unrecognized extension ids: ${unknownIds.join(", ")}`);
  const decodeErrors = extensions.filter((e) => typeof e.fields.decodeError === "string").map((e) => e.id);
  if (decodeErrors.length) problems.push(`extensions that failed to decode: ${decodeErrors.join(", ")}`);

  const complete = walk.complete && unknownIds.length === 0 && decodeErrors.length === 0 && duplicateIds.length === 0;
  const confidence = !complete ? "low" : uncorroboratedIds.length > 0 ? "partial" : "high";

  const byAuthority = new Map<string, string[]>();
  for (const power of powers) {
    if (!power.authority) continue;
    const list = byAuthority.get(power.authority) ?? [];
    list.push(power.id);
    byAuthority.set(power.authority, list);
  }
  const authorityRollup = [...byAuthority.entries()]
    .map(([authority, powerIds]) => ({ authority, powerIds, singleKeyConcentration: powerIds.length >= 2 }))
    .sort((a, b) => b.powerIds.length - a.powerIds.length);

  let verdict: MintIntelReport["verdict"];
  if (!complete) {
    verdict = { kind: "INCOMPLETE_READ", headline: "This mint was not fully decoded - no clean reading is offered.", note: NOTE };
  } else if (powers.length === 0) {
    verdict = { kind: "NO_RETAINED_POWERS", headline: "No retained issuer powers found in the decoded account.", note: NOTE };
  } else {
    const top = authorityRollup[0];
    const concentration = top && top.powerIds.length >= 2 ? ` One key (${top.authority}) holds ${top.powerIds.length} of them.` : "";
    verdict = { kind: "RETAINED_POWERS", headline: `${powers.length} retained power${powers.length === 1 ? "" : "s"} decoded on this mint.${concentration}`, note: NOTE };
  }

  return {
    schema: "pnthr.mint-intel/0.1",
    program: { id: options.programId, label },
    slot: options.slot ?? null,
    base,
    extensions,
    coverage: { complete, confidence, problems, unknownIds, uncorroboratedIds },
    powers,
    authorityRollup,
    recognizedIssuer: options.recognizedIssuer ?? null,
    verdict,
  };
}
