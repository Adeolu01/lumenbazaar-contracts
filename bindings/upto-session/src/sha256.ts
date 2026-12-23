// SPDX-License-Identifier: MIT OR Apache-2.0
import { Buffer } from "buffer";
import { hash } from "@stellar/stellar-sdk";

/**
 * SHA-256 of UTF-8 text as lowercase hex.
 *
 * Runtime-neutral: it uses the Stellar SDK's pure-JavaScript hash instead of
 * `node:crypto`, so the bindings load in browsers and bundlers without a Node
 * crypto polyfill and without relying on the asynchronous WebCrypto API.
 * Output is byte-for-byte identical to `createHash("sha256")`.
 */
export function sha256Hex(text: string): string {
  return Buffer.from(hash(Buffer.from(text, "utf8"))).toString("hex");
}
