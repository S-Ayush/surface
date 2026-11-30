/**
 * `?filter=` (SPEC-021 §3.3 item 2, §4.6): the filter JSON as UTF-8, then base64url without
 * padding. Pure TypeScript with no `TextEncoder` or `btoa`, because the domain package has no
 * platform types and runs in the browser and Node alike.
 */
import { utf8Bytes } from '../sha1.js';
import { FilterSchema, type Filter } from './ast.js';

/** The longest encoded value the address may carry (§3.3 item 2); the caller enforces it. */
export const FILTER_PARAM_MAX_LENGTH = 4_000;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function base64urlEncode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    const n = (a << 16) | (b << 8) | c;
    out += ALPHABET.charAt((n >> 18) & 63) + ALPHABET.charAt((n >> 12) & 63);
    if (i + 1 < bytes.length) out += ALPHABET.charAt((n >> 6) & 63);
    if (i + 2 < bytes.length) out += ALPHABET.charAt(n & 63);
  }
  return out;
}

/** Bytes of a base64url text, or undefined for anything `base64urlEncode` couldn't have written. */
function base64urlDecode(text: string): Uint8Array | undefined {
  if (text.length % 4 === 1) return undefined;
  const bytes: number[] = [];
  let bits = 0;
  let acc = 0;
  for (const ch of text) {
    const value = ALPHABET.indexOf(ch);
    if (value < 0) return undefined;
    acc = (acc << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((acc >> bits) & 0xff);
      acc &= (1 << bits) - 1;
    }
  }
  const decoded = Uint8Array.from(bytes);
  // Leftover bits must be zero, so one value has one spelling.
  return base64urlEncode(decoded) === text ? decoded : undefined;
}

/** Strict UTF-8: undefined for a truncated, overlong or surrogate sequence, or one past U+10FFFF. */
function utf8Decode(bytes: Uint8Array): string | undefined {
  let out = '';
  for (let i = 0; i < bytes.length;) {
    const first = bytes[i] ?? 0;
    let length: number;
    let code: number;
    let min: number;
    if (first < 0x80) {
      out += String.fromCharCode(first);
      i += 1;
      continue;
    } else if (first >= 0xc2 && first <= 0xdf) {
      [length, code, min] = [2, first & 0x1f, 0x80];
    } else if (first >= 0xe0 && first <= 0xef) {
      [length, code, min] = [3, first & 0x0f, 0x800];
    } else if (first >= 0xf0 && first <= 0xf4) {
      [length, code, min] = [4, first & 0x07, 0x10000];
    } else {
      return undefined;
    }
    if (i + length > bytes.length) return undefined;
    for (let k = 1; k < length; k++) {
      const next = bytes[i + k] ?? 0;
      if ((next & 0xc0) !== 0x80) return undefined;
      code = (code << 6) | (next & 0x3f);
    }
    if (code < min || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return undefined;
    out += String.fromCodePoint(code);
    i += length;
  }
  return out;
}

/** The `?filter` value of a filter. */
export function encodeFilterParam(filter: Filter): string {
  return base64urlEncode(utf8Bytes(JSON.stringify(filter)));
}

export type DecodedFilterParam =
  { readonly ok: true; readonly filter: Filter } | { readonly ok: false };

/**
 * The filter a `?filter` value holds, or `{ok: false}` ("invalid") for anything that isn't a
 * value `encodeFilterParam` could write for a filter `FilterSchema` accepts. Never throws.
 */
export function decodeFilterParam(value: string): DecodedFilterParam {
  try {
    const bytes = base64urlDecode(value);
    const json = bytes === undefined ? undefined : utf8Decode(bytes);
    if (json === undefined) return { ok: false };
    const parsed = FilterSchema.safeParse(JSON.parse(json));
    return parsed.success ? { ok: true, filter: parsed.data } : { ok: false };
  } catch {
    return { ok: false };
  }
}
