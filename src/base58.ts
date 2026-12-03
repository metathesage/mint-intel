/* Solana base58 (Bitcoin alphabet). No dependencies. Used so the decoder can
   render pubkeys from raw account bytes without trusting a provider's JSON. */

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const INDEX = new Map<string, number>([...ALPHABET].map((c, i) => [c, i]));

export function base58Encode(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";

  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;

  const digits: number[] = [];
  for (let i = zeros; i < bytes.length; i += 1) {
    let carry = bytes[i];
    for (let d = 0; d < digits.length; d += 1) {
      carry += digits[d] * 256;
      digits[d] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }

  let out = "1".repeat(zeros);
  for (let d = digits.length - 1; d >= 0; d -= 1) out += ALPHABET[digits[d]];
  return out;
}

export function base58Decode(value: string): Uint8Array {
  if (value.length === 0) return new Uint8Array(0);

  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros += 1;

  const bytes: number[] = [];
  for (let i = zeros; i < value.length; i += 1) {
    const digit = INDEX.get(value[i]);
    if (digit === undefined) throw new Error(`invalid base58 character "${value[i]}" at ${i}`);
    let carry = digit;
    for (let b = 0; b < bytes.length; b += 1) {
      carry += bytes[b] * 58;
      bytes[b] = carry & 0xff;
      carry = carry >> 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry = carry >> 8;
    }
  }

  const out = new Uint8Array(zeros + bytes.length);
  for (let b = bytes.length - 1; b >= 0; b -= 1) out[zeros + bytes.length - 1 - b] = bytes[b];
  return out;
}
