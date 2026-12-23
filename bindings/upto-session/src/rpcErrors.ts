// SPDX-License-Identifier: MIT OR Apache-2.0
export type RpcErrorKind = "transport" | "rate_limited" | "not_found" | "invalid_request" | "simulation" | "unknown";

export interface RpcErrorClassification {
  readonly kind: RpcErrorKind;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  readonly message: string;
}

export function classifyRpcError(error: unknown): RpcErrorClassification {
  const value = error as { status?: number; code?: number; message?: string; retryAfter?: number };
  const status = value?.status ?? value?.code;
  const message = String(value?.message ?? error ?? "RPC error");
  if (status === 429 || /rate.?limit|too many/i.test(message)) {
    return { kind: "rate_limited", retryable: true, retryAfterMs: value?.retryAfter, message };
  }
  if (status === 404 || /not found/i.test(message)) return { kind: "not_found", retryable: false, message };
  if (status !== undefined && status >= 400 && status < 500) return { kind: "invalid_request", retryable: false, message };
  if (/simulation|host error|contract error/i.test(message)) return { kind: "simulation", retryable: false, message };
  if (status !== undefined && status >= 500) return { kind: "transport", retryable: true, message };
  return { kind: "unknown", retryable: false, message };
}
