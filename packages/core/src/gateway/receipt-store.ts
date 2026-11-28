// FP47-external-model-gateway-core — durable receipt & provenance records.
//
// Node §6.4/§6.5 require a per-call receipt (request hash, provider/model
// identity, bytes in/out, latency, outcome, FP31 ledger reference) and a
// provenance record linking the call to its inputs and any output CAS ref
// (AI-12). Both are written as immutable content-addressed objects in the
// project CAS (AI-11): the `sha256:` ref IS the record's identity, it survives a
// restart with the store, and a reader re-hashes the object on every read
// (tamper-evident). No credential value is ever recorded — only the alias.
//
// The records are CANONICAL JSON (the same normalizer the CAS uses for
// capability params), so a record's ref is stable for identical content.
import { canonicalizeCapabilityParams, type CasByteStore } from "@motion/project-store";

import type { GatewayProvenanceRecord, GatewayReceiptRecord } from "./contract.js";
import { GatewayError } from "./errors.js";

/** The receipt/provenance persistence surface, backed by the project CAS. */
export interface GatewayRecordStore {
  putReceipt(record: GatewayReceiptRecord): string;
  readReceipt(ref: string): GatewayReceiptRecord;
  putProvenance(record: GatewayProvenanceRecord): string;
  readProvenance(ref: string): GatewayProvenanceRecord;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function encodeRecord(record: unknown): Uint8Array {
  return encoder.encode(canonicalizeCapabilityParams(record));
}

function decodeRecord(bytes: Uint8Array, expectedKind: string, ref: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(bytes));
  } catch (error) {
    throw new GatewayError("internal_error", `gateway record ${ref} is not valid JSON: ${String(error)}`);
  }
  if (typeof parsed !== "object" || parsed === null || (parsed as { kind?: unknown }).kind !== expectedKind) {
    throw new GatewayError("internal_error", `gateway record ${ref} is not a ${expectedKind} record.`);
  }
  return parsed as Record<string, unknown>;
}

/** Wraps a CAS byte store as the gateway's durable record store. */
export function createGatewayRecordStore(cas: CasByteStore): GatewayRecordStore {
  return {
    putReceipt(record: GatewayReceiptRecord): string {
      return cas.putObject(encodeRecord(record)).contentHash;
    },
    readReceipt(ref: string): GatewayReceiptRecord {
      const parsed = decodeRecord(cas.readObject(ref), "external_model_gateway_receipt", ref);
      return parsed as unknown as GatewayReceiptRecord;
    },
    putProvenance(record: GatewayProvenanceRecord): string {
      return cas.putObject(encodeRecord(record)).contentHash;
    },
    readProvenance(ref: string): GatewayProvenanceRecord {
      const parsed = decodeRecord(cas.readObject(ref), "external_model_gateway_provenance", ref);
      return parsed as unknown as GatewayProvenanceRecord;
    },
  };
}
