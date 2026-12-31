import { createHash } from "node:crypto";

/**
 * Canonical Claret external host adapter contracts (`docs/adapters-m5.md`).
 *
 * Mirrors `lib/store.blood` (`StoreKey`, `StoreSnapshot<T>`, `QueryStore<T>`,
 * `StoreRegistry`, `PendingWrite`, `OutboxEnvelopeV1`, `Outbox`) without any
 * framework coupling.
 */

export const STORE_OUTBOX_SCHEMA_VERSION = 1 as const;

export type RefreshMode = "Direct" | "Refetch";

export type DbErrorKind =
  | "InvalidInput"
  | "InvalidResponse"
  | "Denied"
  | "Cancelled"
  | "Timeout"
  | "Unavailable"
  | "Conflict"
  | "UnknownCommit"
  | "NotFound"
  | "AlreadyExists"
  | "StatementFailed"
  | "Failed";

export type Phase =
  | "Build"
  | "Validate"
  | "Open"
  | "Auth"
  | "Use"
  | "SessionVar"
  | "Reset"
  | "Query"
  | "Decode"
  | "Begin"
  | "Commit"
  | "Cancel"
  | "Close";

export type WriteState = "None" | "InOpenTransaction" | "Committed" | "Unknown";

/**
 * Redacted database error wire shape.
 * Intentionally carries NO SQL, bound values, credentials, or raw server text.
 */
export interface DbError {
  readonly kind: DbErrorKind;
  readonly phase: Phase;
  readonly write_state: WriteState;
  readonly statement_index: number | null;
}

export type StoreErrorKind =
  | "StorageFailed"
  | "PrincipalMismatch"
  | "UnknownCommitSuspended"
  | "InvalidOverlay"
  | "InvalidKey"
  | "IoFailure";

/** Redacted store/outbox error carrying no SQL, bound values, or credentials. */
export class StoreError extends Error {
  readonly kind: StoreErrorKind;

  constructor(kind: StoreErrorKind, message?: string) {
    super(message ?? `claret store error: ${kind}`);
    this.name = "StoreError";
    this.kind = kind;
  }
}

export interface StoreKey {
  readonly principal_id: string;
  readonly mode: RefreshMode;
  readonly sql: string;
  readonly bindings_digest: string;
}

export interface LoadingSnapshot {
  readonly status: "loading";
}

export interface SuccessSnapshot<T> {
  readonly status: "success";
  readonly data: readonly T[];
  readonly stale: boolean;
  readonly revision: number;
}

export interface ErrorSnapshot<T> {
  readonly status: "error";
  readonly error: DbError;
  readonly previous?: readonly T[];
  readonly stale: boolean;
  readonly revision: number;
}

export type StoreSnapshot<T> =
  | LoadingSnapshot
  | SuccessSnapshot<T>
  | ErrorSnapshot<T>;

export interface SkippedSnapshot {
  readonly status: "skipped";
}

export type WriteOpKind = "create" | "update" | "delete";

export type PendingStatus =
  | "queued"
  | "in_flight"
  | "needs_reconciliation"
  | "failed";

/** Canonical version-1 outbox entry wire shape (`docs/adapters-m5.md §2.3`). */
export interface PendingWrite {
  readonly op_id: string;
  readonly principal_id: string;
  readonly table: string;
  readonly record_id_pb: string | null;
  readonly kind: WriteOpKind;
  readonly payload_pb: string;
  readonly clear_fields: readonly string[];
  readonly status: PendingStatus;
  readonly in_flight: boolean;
  readonly created_at_ms: number;
}

/** Canonical version-1 outbox JSON persistence envelope (`C22`). */
export interface OutboxEnvelopeV1 {
  readonly version: typeof STORE_OUTBOX_SCHEMA_VERSION;
  readonly entries: readonly PendingWrite[];
}

export type LiveCloseReason =
  | "Closed"
  | "Disconnected"
  | "Killed"
  | "Stale"
  | "AuthRevoked";

export type LiveEvent<T> =
  | { readonly type: "stale" }
  | { readonly type: "disconnected"; readonly reason: LiveCloseReason }
  | { readonly type: "killed" }
  | { readonly type: "rows"; readonly data: readonly T[] };

export type OutboxDispatchOutcome<T = unknown> =
  | { readonly status: "committed"; readonly op_id: string; readonly value?: T }
  | { readonly status: "rolled_back"; readonly op_id: string; readonly error: DbError }
  | {
      readonly status: "suspended_for_reconciliation";
      readonly op_id: string;
      readonly error: DbError;
    }
  | { readonly status: "not_found"; readonly op_id: string };

export type DispatchResult<T = unknown> =
  | { readonly ok: true; readonly value?: T }
  | { readonly ok: false; readonly error: DbError };

/** Read-only reactive query subscription contract consumed by UI adapters (`C23-C26`). */
export interface QueryReadable<T> {
  subscribe(listener: () => void): () => void;
  getSnapshot(): StoreSnapshot<T>;
}

/** Read-only reactive subscription contract consumed by UI adapters (`C23-C26`). */
export interface PendingReadable {
  subscribe(listener: () => void): () => void;
  getSnapshot(): readonly PendingWrite[];
}

export interface PendingSource {
  readonly pending: PendingReadable;
}

/**
 * Wrapper for pre-encoded canonical `surrealdb.protocol.v1.Value` wire bytes
 * when hashing extended SurrealDB binding types (`RecordId`, `Decimal`, `Uuid`,
 * `Duration`, `Set`, `Uint`, etc.) through `computeBindingsDigest`.
 */
export interface ProtoValueBytes {
  readonly __claretProtoValueBytes: Uint8Array;
}

export function protoValueBytes(bytes: Uint8Array): ProtoValueBytes {
  return Object.freeze({ __claretProtoValueBytes: new Uint8Array(bytes) });
}

export const LOADING_SNAPSHOT: LoadingSnapshot = Object.freeze({
  status: "loading" as const,
});

export const SKIPPED_SNAPSHOT: SkippedSnapshot = Object.freeze({
  status: "skipped" as const,
});

export const EMPTY_PENDING: readonly PendingWrite[] = Object.freeze([]);

// ---------------------------------------------------------------------------
// Canonical Protobuf wire helpers (`surrealdb.protocol.v1.Value`)
// ---------------------------------------------------------------------------

const textEncoder = new TextEncoder();
const textDecoderFatal = new TextDecoder("utf-8", { fatal: true });

const I64_MIN = -(1n << 63n);
const I64_MAX = (1n << 63n) - 1n;
const U64_MAX = (1n << 64n) - 1n;
const MAX_PROTO_DEPTH = 64;

function compareUtf8(a: string, b: string): number {
  const ba = textEncoder.encode(a);
  const bb = textEncoder.encode(b);
  const min = Math.min(ba.byteLength, bb.byteLength);
  for (let i = 0; i < min; i++) {
    const diff = (ba[i] ?? 0) - (bb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return ba.byteLength - bb.byteLength;
}

function encodeU64Be(value: number): Uint8Array {
  const out = new Uint8Array(8);
  const view = new DataView(out.buffer);
  view.setBigUint64(0, BigInt(value), false);
  return out;
}

function encodeVarint32(value: number): Uint8Array {
  const out: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return new Uint8Array(out);
}

function encodeVarint64(value: bigint): Uint8Array {
  let v = BigInt.asUintN(64, value);
  const out: number[] = [];
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return new Uint8Array(out);
}

/**
 * Reads an unsigned 32-bit varint safely, rejecting truncated inputs,
 * > 5-byte encodings, and 32-bit overflows (`shift === 28 && (byte & 0xf0) !== 0`).
 */
function readVarint32(
  buf: Uint8Array,
  offset: number,
): { value: number; next: number } | null {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length && shift <= 28) {
    const byte = buf[pos];
    if (byte === undefined) return null;
    if (shift === 28 && (byte & 0xf0) !== 0) {
      return null; // Reject 32-bit overflow / > 5-byte varint
    }
    result |= (byte & 0x7f) << shift;
    pos += 1;
    if ((byte & 0x80) === 0) {
      return { value: result >>> 0, next: pos };
    }
    shift += 7;
  }
  return null;
}

/** Skips a canonical varint up to 10 bytes (valid 64-bit protobuf varint). */
function skipVarint64(buf: Uint8Array, offset: number): number | null {
  let pos = offset;
  for (let i = 0; i < 10; i++) {
    const byte = buf[pos];
    if (byte === undefined) return null;
    if (i === 9 && byte > 1) return null; // > 64-bit varint
    pos += 1;
    if ((byte & 0x80) === 0) return pos;
  }
  return null;
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

function encodeLengthDelimited(fieldNumber: number, payload: Uint8Array): Uint8Array {
  const tag = encodeVarint32((fieldNumber << 3) | 2);
  const len = encodeVarint32(payload.byteLength);
  return concatBytes([tag, len, payload]);
}

function encodeProtoFieldInt64(fieldNumber: number, value: bigint): Uint8Array {
  return concatBytes([
    encodeVarint32((fieldNumber << 3) | 0),
    encodeVarint64(value),
  ]);
}

function encodeProtoFieldFloat64(fieldNumber: number, value: number): Uint8Array {
  const buf = new Uint8Array(8);
  new DataView(buf.buffer).setFloat64(0, value, true);
  return concatBytes([encodeVarint32((fieldNumber << 3) | 1), buf]);
}

/** Helper to encode a string into `surrealdb.protocol.v1.Value.string` (field 7). */
export function encodeProtoStringValue(value: string): Uint8Array {
  return encodeLengthDelimited(7, textEncoder.encode(value));
}

/**
 * Encodes a map of `(key -> raw protobuf Value bytes)` into a canonical
 * `surrealdb.protocol.v1.Value.Object` message with ascending UTF-8 byte order,
 * matching `lib/proto/surrealdb/protocol/v1/value.pb.blood`.
 */
export function encodeProtoObjectValue(
  fields: ReadonlyMap<string, Uint8Array>,
): Uint8Array {
  const sorted = [...fields.entries()].sort(([a], [b]) => compareUtf8(a, b));
  const kvChunks: Uint8Array[] = [];
  for (const [k, v] of sorted) {
    const keyBytes = textEncoder.encode(k);
    // Proto3 `KeyValue.write`: omits scalar `string key = 1` when empty.
    const kvPayload =
      keyBytes.byteLength > 0
        ? concatBytes([
            encodeLengthDelimited(1, keyBytes),
            encodeLengthDelimited(2, v),
          ])
        : encodeLengthDelimited(2, v);
    kvChunks.push(encodeLengthDelimited(1, kvPayload));
  }
  return encodeLengthDelimited(19, concatBytes(kvChunks));
}

/**
 * Encodes a `surrealdb.protocol.v1.Value.RecordId` (field 14) with a table
 * name and string or int64 `RecordIdKey`.
 */
export function encodeProtoRecordIdValue(
  table: string,
  idKey: string | number | bigint,
): Uint8Array {
  if (!table || !table.trim()) {
    throw new StoreError("InvalidOverlay", "RecordId table must not be empty");
  }
  let keyBytes: Uint8Array;
  if (typeof idKey === "string") {
    keyBytes = encodeLengthDelimited(2, textEncoder.encode(idKey));
  } else if (typeof idKey === "number") {
    if (!Number.isSafeInteger(idKey)) {
      throw new StoreError("InvalidOverlay", "RecordId numeric key must be a safe integer");
    }
    keyBytes = encodeProtoFieldInt64(1, BigInt(idKey));
  } else {
    if (idKey < I64_MIN || idKey > I64_MAX) {
      throw new StoreError("InvalidOverlay", "RecordId bigint key out of int64 range");
    }
    keyBytes = encodeProtoFieldInt64(1, idKey);
  }
  const recordIdPayload = concatBytes([
    encodeLengthDelimited(1, textEncoder.encode(table)),
    encodeLengthDelimited(2, keyBytes),
  ]);
  return encodeLengthDelimited(14, recordIdPayload);
}

/** Encodes a `surrealdb.protocol.v1.Value.RecordId` into standard base64. */
export function encodeProtoRecordIdBase64(
  table: string,
  idKey: string | number | bigint,
): string {
  return encodeBase64(encodeProtoRecordIdValue(table, idKey));
}

function isProtoValueWrapper(value: unknown): value is ProtoValueBytes {
  return Boolean(
    value &&
      typeof value === "object" &&
      "__claretProtoValueBytes" in value &&
      (value as Record<string, unknown>).__claretProtoValueBytes instanceof
        Uint8Array,
  );
}

/**
 * Encodes a JS binding value into canonical `surrealdb.protocol.v1.Value`
 * protobuf bytes matching `lib/value.blood`'s `value_to_proto` byte-for-byte.
 */
export function encodeValueToProtoBytes(value: unknown, depth = 0): Uint8Array {
  if (depth > MAX_PROTO_DEPTH) {
    throw new StoreError("InvalidKey", "binding nesting exceeds maximum depth");
  }
  if (value === undefined) {
    return encodeLengthDelimited(1, new Uint8Array(0)); // NoneValue = 1
  }
  if (value === null) {
    return encodeLengthDelimited(2, new Uint8Array(0)); // NullValue = 2
  }
  if (typeof value === "boolean") {
    return new Uint8Array([(3 << 3) | 0, value ? 1 : 0]); // bool = 3
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new StoreError("InvalidKey", "non-finite float is not allowed in bindings");
    }
    if (Number.isSafeInteger(value) && !Object.is(value, -0)) {
      return encodeProtoFieldInt64(4, BigInt(value)); // int64 = 4
    }
    return encodeProtoFieldFloat64(5, value); // float64 = 5
  }
  if (typeof value === "bigint") {
    if (value >= I64_MIN && value <= I64_MAX) {
      return encodeProtoFieldInt64(4, value); // int64 = 4
    }
    if (value > I64_MAX && value <= U64_MAX) {
      return concatBytes([
        encodeVarint32((29 << 3) | 0), // u64 = 29
        encodeVarint64(value),
      ]);
    }
    throw new StoreError("InvalidKey", "bigint binding out of int64/u64 range");
  }
  if (typeof value === "string") {
    return encodeProtoStringValue(value); // string = 7
  }
  if (typeof value === "function" || typeof value === "symbol") {
    throw new StoreError("InvalidKey", "unsupported binding value type");
  }
  if (value instanceof Uint8Array) {
    return encodeLengthDelimited(8, value); // bytes = 8
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    if (!Number.isFinite(ms)) {
      throw new StoreError("InvalidKey", "invalid Date in bindings");
    }
    const seconds = BigInt(Math.floor(ms / 1000));
    const remMs = ms - Number(seconds) * 1000;
    const nanos = Math.trunc(remMs * 1_000_000);
    const chunks: Uint8Array[] = [];
    if (seconds !== 0n) {
      chunks.push(encodeProtoFieldInt64(1, seconds));
    }
    if (nanos !== 0) {
      chunks.push(
        concatBytes([encodeVarint32((2 << 3) | 0), encodeVarint32(nanos)]),
      );
    }
    return encodeLengthDelimited(10, concatBytes(chunks)); // Datetime = 10
  }
  if (isProtoValueWrapper(value)) {
    if (value.__claretProtoValueBytes.byteLength === 0) {
      throw new StoreError("InvalidKey", "empty raw protobuf Value bytes");
    }
    return new Uint8Array(value.__claretProtoValueBytes);
  }
  if (Array.isArray(value)) {
    const itemChunks = value.map((item) =>
      encodeLengthDelimited(1, encodeValueToProtoBytes(item, depth + 1)),
    );
    return encodeLengthDelimited(20, concatBytes(itemChunks)); // Array = 20
  }
  if (typeof value === "object") {
    const fields = new Map<string, Uint8Array>();
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      fields.set(k, encodeValueToProtoBytes(v, depth + 1));
    }
    return encodeProtoObjectValue(fields); // Object = 19
  }
  throw new StoreError("InvalidKey", "unsupported binding value");
}

/**
 * Computes the EXACT canonical SHA-256 bindings digest matching
 * `lib/store.blood:124-143` (`make_store_key`) byte-for-byte:
 *
 * `sha256("claret.store.bindings.v1\0" || u64_be(len) || (u64_be(k.len) || k || u64_be(wire.len) || wire)*)`
 * with keys sorted in ascending UTF-8 byte order and each value encoded as
 * canonical `surrealdb.protocol.v1.Value` Protobuf wire bytes.
 */
export function computeBindingsDigest(
  bindings?: Readonly<Record<string, unknown>>,
): string {
  const hash = createHash("sha256");
  hash.update(textEncoder.encode("claret.store.bindings.v1\0"));
  if (!bindings) {
    hash.update(encodeU64Be(0));
    return hash.digest("hex");
  }
  const keys = Object.keys(bindings).sort(compareUtf8);
  hash.update(encodeU64Be(keys.length));
  for (const key of keys) {
    const keyBytes = textEncoder.encode(key);
    const wire = encodeValueToProtoBytes(bindings[key]);
    hash.update(encodeU64Be(keyBytes.byteLength));
    hash.update(keyBytes);
    hash.update(encodeU64Be(wire.byteLength));
    hash.update(wire);
  }
  return hash.digest("hex");
}

/** Creates a validated, principal-scoped `StoreKey`. */
export function makeStoreKey(
  principal_id: string,
  mode: RefreshMode,
  sql: string,
  bindings?: Readonly<Record<string, unknown>>,
): StoreKey {
  if (!principal_id || !principal_id.trim()) {
    throw new StoreError("InvalidKey", "principal_id must not be empty");
  }
  if (!sql || !sql.trim()) {
    throw new StoreError("InvalidKey", "sql must not be empty");
  }
  return Object.freeze({
    principal_id,
    mode,
    sql,
    bindings_digest: computeBindingsDigest(bindings),
  });
}

/** Deterministic map key for a `StoreKey`. */
export function serializeStoreKey(key: StoreKey): string {
  return JSON.stringify([
    key.principal_id,
    key.mode,
    key.sql,
    key.bindings_digest,
  ]);
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return false;
  }
  if (a instanceof Uint8Array || b instanceof Uint8Array) {
    if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) return false;
    if (a.byteLength !== b.byteLength) return false;
    for (let i = 0; i < a.byteLength; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }
  if (a instanceof Date || b instanceof Date) {
    if (!(a instanceof Date) || !(b instanceof Date)) return false;
    return Object.is(a.getTime(), b.getTime());
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const aKeys = Object.keys(a as Record<string, unknown>);
  const bKeys = Object.keys(b as Record<string, unknown>);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (
      !deepEqual(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
      )
    ) {
      return false;
    }
  }
  return true;
}

const STANDARD_BASE64_RE =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function isValidStandardBase64(value: string): boolean {
  if (value.length === 0) return true;
  if (value.length % 4 !== 0) return false;
  return STANDARD_BASE64_RE.test(value);
}

export function encodeBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

export function decodeBase64(b64: string): Uint8Array {
  if (!isValidStandardBase64(b64)) {
    throw new StoreError("IoFailure", "invalid standard base64 payload");
  }
  return new Uint8Array(Buffer.from(b64, "base64"));
}

// ---------------------------------------------------------------------------
// Strict Protobuf decoders for `Value.Object` and `Value.RecordId`
// ---------------------------------------------------------------------------

function decodeProtoObjectValue(
  raw: Uint8Array,
): Map<string, Uint8Array> | null {
  // Value { oneof value { Object object = 19; } }
  const outerTag = readVarint32(raw, 0);
  if (!outerTag || outerTag.value !== ((19 << 3) | 2)) return null;
  const outerLen = readVarint32(raw, outerTag.next);
  if (!outerLen || outerLen.next + outerLen.value !== raw.byteLength) return null;

  const objBytes = raw.subarray(outerLen.next, outerLen.next + outerLen.value);
  const entries = new Map<string, Uint8Array>();

  let pos = 0;
  while (pos < objBytes.byteLength) {
    const kvTag = readVarint32(objBytes, pos);
    if (!kvTag || kvTag.value !== ((1 << 3) | 2)) return null;
    const kvLen = readVarint32(objBytes, kvTag.next);
    if (!kvLen || kvLen.next + kvLen.value > objBytes.byteLength) return null;
    const kvSlice = objBytes.subarray(kvLen.next, kvLen.next + kvLen.value);
    pos = kvLen.next + kvLen.value;

    let kPos = 0;
    let key = "";
    let valBytes: Uint8Array | undefined;
    while (kPos < kvSlice.byteLength) {
      const fTag = readVarint32(kvSlice, kPos);
      if (!fTag) return null;
      const fNum = fTag.value >>> 3;
      const wireType = fTag.value & 7;
      if (wireType !== 2) return null;
      const fLen = readVarint32(kvSlice, fTag.next);
      if (!fLen || fLen.next + fLen.value > kvSlice.byteLength) return null;
      const fieldSlice = kvSlice.subarray(fLen.next, fLen.next + fLen.value);
      kPos = fLen.next + fLen.value;

      if (fNum === 1) {
        try {
          key = textDecoderFatal.decode(fieldSlice);
        } catch {
          return null;
        }
      } else if (fNum === 2) {
        valBytes = new Uint8Array(fieldSlice);
      } else {
        return null;
      }
    }
    if (valBytes === undefined || valBytes.byteLength === 0) return null;
    if (entries.has(key)) return null; // value.proto forbids duplicate keys
    entries.set(key, valBytes);
  }
  return entries;
}

/**
 * Validates that `raw` is a well-formed `surrealdb.protocol.v1.Value.RecordId`
 * (field 14) with a non-empty UTF-8 `table` and a populated `RecordIdKey`.
 */
export function decodeProtoRecordIdValue(
  raw: Uint8Array,
): { readonly table: string } | null {
  const outerTag = readVarint32(raw, 0);
  if (!outerTag || outerTag.value !== ((14 << 3) | 2)) return null;
  const outerLen = readVarint32(raw, outerTag.next);
  if (!outerLen || outerLen.next + outerLen.value !== raw.byteLength) return null;

  const ridBytes = raw.subarray(outerLen.next, outerLen.next + outerLen.value);
  let pos = 0;
  let table: string | undefined;
  let hasIdKey = false;

  while (pos < ridBytes.byteLength) {
    const fTag = readVarint32(ridBytes, pos);
    if (!fTag) return null;
    const fNum = fTag.value >>> 3;
    const wireType = fTag.value & 7;
    if (wireType !== 2) return null;
    const fLen = readVarint32(ridBytes, fTag.next);
    if (!fLen || fLen.next + fLen.value > ridBytes.byteLength) return null;
    const slice = ridBytes.subarray(fLen.next, fLen.next + fLen.value);
    pos = fLen.next + fLen.value;

    if (fNum === 1) {
      try {
        table = textDecoderFatal.decode(slice);
      } catch {
        return null;
      }
    } else if (fNum === 2) {
      if (!isValidRecordIdKeyBytes(slice)) return null;
      hasIdKey = true;
    } else {
      return null;
    }
  }

  if (!table || !table.trim() || !hasIdKey) return null;
  return { table };
}

function isValidRecordIdKeyBytes(keyBytes: Uint8Array): boolean {
  if (keyBytes.byteLength === 0) return false;
  let pos = 0;
  let armCount = 0;
  while (pos < keyBytes.byteLength) {
    const tag = readVarint32(keyBytes, pos);
    if (!tag) return false;
    const fieldNum = tag.value >>> 3;
    const wireType = tag.value & 7;
    armCount += 1;
    // RecordIdKey oneof id arms:
    // 1: int64 (varint 0)
    // 2: string (len 2)
    // 3: Uuid (len 2)
    // 4: Array (len 2)
    // 5: RecordIdKeyRange (len 2)
    // 6: Object (len 2)
    // 7: float64 (fixed64 1)
    // 8: Decimal (len 2)
    if (fieldNum === 1 && wireType === 0) {
      const next = skipVarint64(keyBytes, tag.next);
      if (next === null) return false;
      pos = next;
    } else if (fieldNum === 7 && wireType === 1) {
      if (tag.next + 8 > keyBytes.byteLength) return false;
      pos = tag.next + 8;
    } else if (
      (fieldNum === 2 ||
        fieldNum === 3 ||
        fieldNum === 4 ||
        fieldNum === 5 ||
        fieldNum === 6 ||
        fieldNum === 8) &&
      wireType === 2
    ) {
      const len = readVarint32(keyBytes, tag.next);
      if (!len || len.next + len.value > keyBytes.byteLength) return false;
      if (fieldNum === 2) {
        try {
          textDecoderFatal.decode(
            keyBytes.subarray(len.next, len.next + len.value),
          );
        } catch {
          return false;
        }
      }
      pos = len.next + len.value;
    } else {
      return false;
    }
  }
  return armCount === 1;
}

/**
 * Helper to encode a `surrealdb.protocol.v1.Value.object` from raw field entries
 * into standard base64 for tests and host bridges.
 */
export function encodeProtoObjectBase64(
  fields: Readonly<Record<string, Uint8Array>>,
): string {
  return encodeBase64(encodeProtoObjectValue(new Map(Object.entries(fields))));
}

/**
 * Decodes a standard base64 `surrealdb.protocol.v1.Value.object` into its
 * field map of lossless raw protobuf `Value` bytes, or `null` if not an object.
 */
export function decodeProtoObjectBase64(
  payloadPb: string,
): Map<string, Uint8Array> | null {
  try {
    return decodeProtoObjectValue(decodeBase64(payloadPb));
  } catch {
    return null;
  }
}

export type UpdatePayloadMerger = (
  prevPayloadPb: string,
  nextPayloadPb: string,
  prevClearFields: readonly string[],
  nextClearFields: readonly string[],
) => {
  readonly payload_pb: string;
  readonly clear_fields: readonly string[];
};

/**
 * Default lossless protobuf-aware update merger.
 *
 * Requires BOTH `prevPayloadPb` and `nextPayloadPb` to decode as valid
 * `surrealdb.protocol.v1.Value.Object` payloads; fails closed with
 * `StoreError("InvalidOverlay")` instead of silently dropping `prevPayloadPb`.
 */
export function defaultMergeUpdatePayloads(
  prevPayloadPb: string,
  nextPayloadPb: string,
  prevClearFields: readonly string[],
  nextClearFields: readonly string[],
): { readonly payload_pb: string; readonly clear_fields: readonly string[] } {
  const prevObj = decodeProtoObjectBase64(prevPayloadPb);
  const nextObj = decodeProtoObjectBase64(nextPayloadPb);

  if (!prevObj || !nextObj) {
    throw new StoreError(
      "InvalidOverlay",
      "cannot coalesce update payloads that are not valid Protobuf Value.Object messages",
    );
  }

  const merged = new Map<string, Uint8Array>(prevObj);
  const clears = new Set<string>(prevClearFields.filter((f) => f !== "id"));

  for (const [k, v] of nextObj.entries()) {
    merged.set(k, v);
    clears.delete(k);
  }
  for (const cf of nextClearFields) {
    if (cf !== "id") {
      merged.delete(cf);
      clears.add(cf);
    }
  }

  return {
    payload_pb: encodeBase64(encodeProtoObjectValue(merged)),
    clear_fields: [...clears].sort(),
  };
}

// ---------------------------------------------------------------------------
// Outbox Envelope V1 validation & lossless serialization
// ---------------------------------------------------------------------------

const VALID_KINDS = new Set<WriteOpKind>(["create", "update", "delete"]);
const VALID_STATUSES = new Set<PendingStatus>([
  "queued",
  "in_flight",
  "needs_reconciliation",
  "failed",
]);

function validatePendingWriteEntry(
  raw: unknown,
  seenOpIds: Set<string>,
  upgradeInFlight: boolean,
): PendingWrite {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new StoreError("IoFailure", "outbox entry must be an object");
  }
  const obj = raw as Record<string, unknown>;
  const op_id = obj.op_id;
  const principal_id = obj.principal_id;
  const table = obj.table;
  const record_id_pb = obj.record_id_pb;
  const kind = obj.kind;
  const payload_pb = obj.payload_pb;
  const clear_fields = obj.clear_fields;
  const status = obj.status;
  const in_flight = obj.in_flight;
  const created_at_ms = obj.created_at_ms;

  if (
    typeof op_id !== "string" ||
    !op_id.trim() ||
    typeof principal_id !== "string" ||
    !principal_id.trim() ||
    typeof table !== "string" ||
    !table.trim()
  ) {
    throw new StoreError("IoFailure", "outbox entry has invalid identifiers");
  }
  if (seenOpIds.has(op_id)) {
    throw new StoreError("IoFailure", "duplicate op_id in outbox envelope");
  }
  seenOpIds.add(op_id);

  if (record_id_pb !== null) {
    if (
      typeof record_id_pb !== "string" ||
      record_id_pb.length === 0 ||
      !isValidStandardBase64(record_id_pb)
    ) {
      throw new StoreError("IoFailure", "invalid record_id_pb base64");
    }
    const decodedRid = decodeProtoRecordIdValue(decodeBase64(record_id_pb));
    if (!decodedRid || decodedRid.table !== table) {
      throw new StoreError(
        "IoFailure",
        "record_id_pb must decode to a Protobuf Value.RecordId matching entry.table",
      );
    }
  }

  if (typeof kind !== "string" || !VALID_KINDS.has(kind as WriteOpKind)) {
    throw new StoreError("IoFailure", "invalid outbox write kind");
  }

  if (typeof payload_pb !== "string" || !isValidStandardBase64(payload_pb)) {
    throw new StoreError("IoFailure", "invalid payload_pb base64");
  }
  if (kind !== "delete") {
    if (decodeProtoObjectValue(decodeBase64(payload_pb)) === null) {
      throw new StoreError(
        "IoFailure",
        "non-delete payload_pb must decode to a Protobuf Value.Object",
      );
    }
  }

  if (
    !Array.isArray(clear_fields) ||
    !clear_fields.every((f) => typeof f === "string")
  ) {
    throw new StoreError("IoFailure", "invalid clear_fields array");
  }

  if (
    typeof status !== "string" ||
    !VALID_STATUSES.has(status as PendingStatus)
  ) {
    throw new StoreError("IoFailure", "invalid outbox status");
  }

  if (typeof in_flight !== "boolean") {
    throw new StoreError("IoFailure", "in_flight must be boolean");
  }

  if (
    typeof created_at_ms !== "number" ||
    !Number.isSafeInteger(created_at_ms) ||
    created_at_ms < 0
  ) {
    throw new StoreError("IoFailure", "invalid created_at_ms timestamp");
  }

  // Restart safety law (docs/adapters-m5.md §2.3 #5):
  // Any entry reloaded with `in_flight == true || status == "in_flight"` MUST
  // upgrade to `status = "needs_reconciliation", in_flight = false`.
  const finalStatus: PendingStatus =
    upgradeInFlight && (in_flight || status === "in_flight")
      ? "needs_reconciliation"
      : (status as PendingStatus);
  const finalInFlight = upgradeInFlight ? false : in_flight;

  return Object.freeze({
    op_id,
    principal_id,
    table,
    record_id_pb,
    kind: kind as WriteOpKind,
    payload_pb,
    clear_fields: Object.freeze([...clear_fields]),
    status: finalStatus,
    in_flight: finalInFlight,
    created_at_ms,
  });
}

/** Validates and encodes entries into a canonical JSON `OutboxEnvelopeV1` string. */
export function encodeOutboxEnvelopeV1(entries: readonly PendingWrite[]): string {
  const seen = new Set<string>();
  const validated = entries.map((entry) =>
    validatePendingWriteEntry(entry, seen, false),
  );
  const envelope: OutboxEnvelopeV1 = {
    version: STORE_OUTBOX_SCHEMA_VERSION,
    entries: validated,
  };
  return JSON.stringify(envelope);
}

/**
 * Decodes and validates an `OutboxEnvelopeV1` from JSON string or parsed object.
 * Defaults to `upgradeInFlight: true` so reloaded in-flight writes become
 * `needs_reconciliation` and are NEVER blindly replayed.
 */
export function decodeOutboxEnvelopeV1(
  raw: string | OutboxEnvelopeV1,
  options: { readonly upgradeInFlight?: boolean } = {},
): OutboxEnvelopeV1 {
  const upgradeInFlight = options.upgradeInFlight ?? true;
  let parsed: unknown;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new StoreError("IoFailure", "corrupt outbox envelope JSON");
    }
  } else {
    parsed = raw;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new StoreError("IoFailure", "outbox envelope must be an object");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== STORE_OUTBOX_SCHEMA_VERSION) {
    throw new StoreError("IoFailure", "unsupported outbox envelope version");
  }
  if (!Array.isArray(obj.entries)) {
    throw new StoreError("IoFailure", "outbox envelope missing entries array");
  }
  const seen = new Set<string>();
  const entries = obj.entries.map((item) =>
    validatePendingWriteEntry(item, seen, upgradeInFlight),
  );
  return Object.freeze({
    version: STORE_OUTBOX_SCHEMA_VERSION,
    entries: Object.freeze(entries),
  });
}

// ---------------------------------------------------------------------------
// QueryStoreHandle<T>: Reactive store state machine (Laws 1-5)
// ---------------------------------------------------------------------------

export interface QueryStoreHooks {
  /** Invoked when the first subscriber attaches (`subscriberCount` 0 -> 1). */
  readonly onActivate?: () => void;
  /** Invoked when the last subscriber detaches (`shouldIdleUnsubscribe` becomes true). */
  readonly onIdle?: () => void;
  /** Invoked if `dispose()` happened while live registration was in flight. */
  readonly onCancelLateRegistration?: () => void;
}

export class QueryStoreHandle<T> implements QueryReadable<T> {
  readonly key: StoreKey;

  #snapshot: StoreSnapshot<T> = LOADING_SNAPSHOT;
  #revision = 0;
  #notifyCount = 0;
  #listeners = new Set<() => void>();
  #idleUnsubscribePending = false;
  #registrationInFlight = false;
  #registered = false;
  #disposed = false;
  #disposeRequestedDuringRegistration = false;
  #lastData: readonly T[] | undefined = undefined;
  #stale = false;
  #killed = false;
  #lastCloseReason: LiveCloseReason | null = null;
  readonly #hooks: QueryStoreHooks;

  constructor(key: StoreKey, hooks: QueryStoreHooks = {}) {
    if (!key.principal_id.trim() || !key.sql.trim()) {
      throw new StoreError("InvalidKey", "StoreKey principal_id and sql must be non-empty");
    }
    this.key = Object.freeze({ ...key });
    this.#hooks = hooks;
  }

  get revision(): number {
    return this.#revision;
  }

  get notifyCount(): number {
    return this.#notifyCount;
  }

  get subscriberCount(): number {
    return this.#listeners.size;
  }

  get shouldIdleUnsubscribe(): boolean {
    return this.#idleUnsubscribePending && this.#listeners.size === 0 && !this.#disposed;
  }

  get isRegistered(): boolean {
    return this.#registered && !this.#disposed;
  }

  get isDisposed(): boolean {
    return this.#disposed;
  }

  get wasDisposedBeforeRegistration(): boolean {
    return this.#disposeRequestedDuringRegistration;
  }

  get isStale(): boolean {
    return this.#stale;
  }

  get isKilled(): boolean {
    return this.#killed;
  }

  get lastCloseReason(): LiveCloseReason | null {
    return this.#lastCloseReason;
  }

  /** Referentially stable snapshot getter (safe for `useSyncExternalStore`). */
  getSnapshot = (): StoreSnapshot<T> => this.#snapshot;

  /**
   * Subscribes to snapshot revision changes.
   * Returns an idempotent unsubscribe function; dropping the final subscriber
   * marks `shouldIdleUnsubscribe === true` immediately.
   */
  subscribe = (listener: () => void): (() => void) => {
    if (this.#disposed) {
      return () => {};
    }
    const wasEmpty = this.#listeners.size === 0;
    this.#listeners.add(listener);
    this.#idleUnsubscribePending = false;
    if (wasEmpty) {
      this.#hooks.onActivate?.();
    }
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const existed = this.#listeners.delete(listener);
      if (existed && this.#listeners.size === 0 && !this.#disposed) {
        this.#idleUnsubscribePending = true;
        this.#hooks.onIdle?.();
      }
    };
  };

  ackIdleUnsubscribe(): void {
    this.#idleUnsubscribePending = false;
  }

  beginRegistration(): boolean {
    if (this.#disposed) return false;
    this.#registrationInFlight = true;
    return true;
  }

  /**
   * Completes live subscription registration.
   * Law 4: If `dispose()` was called while registration was in flight, returns
   * `false` and invokes `onCancelLateRegistration` so the host immediately kills
   * the late server subscription.
   */
  completeRegistration(): boolean {
    this.#registrationInFlight = false;
    if (this.#disposed || this.#disposeRequestedDuringRegistration) {
      this.#registered = false;
      this.#hooks.onCancelLateRegistration?.();
      return false;
    }
    this.#registered = true;
    this.#killed = false;
    this.#lastCloseReason = null;
    return true;
  }

  failRegistration(error: DbError): boolean {
    this.#registrationInFlight = false;
    this.#registered = false;
    if (this.#disposed) return false;
    return this.failRefresh(error);
  }

  /**
   * Publishes a successful data snapshot.
   * Law 2: Identical `(data, stale)` does NOT bump revision or notify listeners.
   */
  publishSuccess(data: readonly T[], stale = false): boolean {
    if (this.#disposed) return false;
    if (
      this.#snapshot.status === "success" &&
      this.#snapshot.stale === stale &&
      deepEqual(this.#snapshot.data, data)
    ) {
      return false;
    }
    const frozenData = Object.freeze([...data]);
    this.#lastData = frozenData;
    this.#stale = stale;
    this.#revision += 1;
    this.#snapshot = Object.freeze({
      status: "success" as const,
      data: frozenData,
      stale,
      revision: this.#revision,
    });
    this.#emit();
    return true;
  }

  /**
   * Law 3: Transitions an existing `success` (or `error`) snapshot to
   * `stale: true` while retaining `data` / `previous`.
   */
  markStale(reason?: LiveCloseReason): boolean {
    if (this.#disposed) return false;
    this.#stale = true;
    if (reason) {
      this.#lastCloseReason = reason;
      if (reason === "Killed") {
        this.#killed = true;
        this.#registered = false;
      } else if (
        reason === "Disconnected" ||
        reason === "Closed" ||
        reason === "AuthRevoked"
      ) {
        this.#registered = false;
      }
    }
    if (this.#snapshot.status === "loading") {
      return false;
    }
    if (this.#snapshot.stale) {
      return false;
    }
    this.#revision += 1;
    if (this.#snapshot.status === "success") {
      this.#snapshot = Object.freeze({
        status: "success" as const,
        data: this.#snapshot.data,
        stale: true,
        revision: this.#revision,
      });
    } else {
      this.#snapshot = Object.freeze({
        status: "error" as const,
        error: this.#snapshot.error,
        ...(this.#snapshot.previous !== undefined
          ? { previous: this.#snapshot.previous }
          : {}),
        stale: true,
        revision: this.#revision,
      });
    }
    this.#emit();
    return true;
  }

  /**
   * Law 3: Emits an `error` snapshot retaining `previous` data with `stale: true`
   * rather than blanking rendered rows. Deduplicates identical error snapshots.
   */
  failRefresh(error: DbError): boolean {
    if (this.#disposed) return false;
    const frozenError: DbError = Object.freeze({ ...error });
    const previous = this.#lastData;
    const stale = true;
    if (
      this.#snapshot.status === "error" &&
      this.#snapshot.stale === stale &&
      deepEqual(this.#snapshot.error, frozenError) &&
      deepEqual(this.#snapshot.previous, previous)
    ) {
      return false;
    }
    this.#stale = stale;
    this.#revision += 1;
    this.#snapshot = Object.freeze({
      status: "error" as const,
      error: frozenError,
      ...(previous !== undefined ? { previous } : {}),
      stale,
      revision: this.#revision,
    });
    this.#emit();
    return true;
  }

  /** Processes a live event signal from the host transport. */
  onLiveEvent(event: LiveEvent<T>): boolean {
    if (this.#disposed) return false;
    switch (event.type) {
      case "stale":
        return this.markStale("Stale");
      case "disconnected":
        return this.markStale(event.reason);
      case "killed":
        return this.markStale("Killed");
      case "rows":
        return this.publishSuccess(event.data, this.#stale);
    }
  }

  /**
   * Disposes the store, detaching all listeners and marking disposal-during-registration
   * if a server registration is still in flight (Law 4).
   */
  dispose(): void {
    if (this.#registrationInFlight) {
      this.#disposeRequestedDuringRegistration = true;
    }
    this.#disposed = true;
    this.#registrationInFlight = false;
    this.#registered = false;
    this.#listeners.clear();
    this.#idleUnsubscribePending = false;
    this.#lastData = undefined;
    this.#stale = false;
    this.#snapshot = LOADING_SNAPSHOT;
  }

  #emit(): void {
    this.#notifyCount += 1;
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }
}

// ---------------------------------------------------------------------------
// OutboxPersistence & OutboxManager (C22)
// ---------------------------------------------------------------------------

export interface OutboxPersistence {
  /**
   * Loads the raw validated `OutboxEnvelopeV1` from storage WITHOUT pre-upgrading
   * `in_flight` entries so `OutboxManager.load()` can detect interrupted in-flight
   * entries, upgrade them to `needs_reconciliation`, and persist the upgrade.
   */
  load(): Promise<OutboxEnvelopeV1 | null>;
  save(envelope: OutboxEnvelopeV1): Promise<void>;
}

export function createMemoryOutboxPersistence(options?: {
  failNextSave?: boolean;
  delayMs?: number;
}): OutboxPersistence & {
  failNextSave: boolean;
  delayMs: number;
  readonly saveCount: number;
  readonly rawJson: string | null;
} {
  let rawJson: string | null = null;
  let saveCount = 0;
  let failNextSave = options?.failNextSave ?? false;
  let delayMs = options?.delayMs ?? 0;

  const waitDelay = async () => {
    if (delayMs > 0) {
      await new Promise<void>((r) => setTimeout(r, delayMs));
    }
  };

  return {
    get failNextSave() {
      return failNextSave;
    },
    set failNextSave(v: boolean) {
      failNextSave = v;
    },
    get delayMs() {
      return delayMs;
    },
    set delayMs(v: number) {
      delayMs = v;
    },
    get saveCount() {
      return saveCount;
    },
    get rawJson() {
      return rawJson;
    },
    async load(): Promise<OutboxEnvelopeV1 | null> {
      await waitDelay();
      if (rawJson === null) return null;
      return decodeOutboxEnvelopeV1(rawJson, { upgradeInFlight: false });
    },
    async save(envelope: OutboxEnvelopeV1): Promise<void> {
      const encoded = encodeOutboxEnvelopeV1(envelope.entries);
      await waitDelay();
      if (failNextSave) {
        failNextSave = false;
        throw new StoreError("StorageFailed", "injected storage failure");
      }
      rawJson = encoded;
      saveCount += 1;
    },
  };
}

export interface OutboxManagerOptions {
  readonly persistence?: OutboxPersistence;
  readonly mergeUpdatePayload?: UpdatePayloadMerger;
  readonly onOptimisticChange?: (entries: readonly PendingWrite[]) => void;
}

export interface EnqueueWriteInput {
  readonly op_id: string;
  readonly principal_id: string;
  readonly table: string;
  readonly record_id_pb: string | null;
  readonly kind: WriteOpKind;
  readonly payload_pb: string;
  readonly clear_fields?: readonly string[];
  readonly created_at_ms?: number;
}

/**
 * Offline-capable, principal-scoped, `UnknownCommit`-safe outbox manager (`C22`).
 *
 * Enforces:
 * - Strict serialization of ALL async state-mutating operations (`load`,
 *   `enqueue`, `drain`, `onDispatchResult`, `reconcileResolved`) through a
 *   single promise-chain mutex so concurrent calls never lose writes,
 *   double-dispatch, or clobber `needs_reconciliation`.
 * - Persist-before-optimistic-display (storage failure leaves in-memory state
 *   and optimistic overlays completely unchanged).
 * - Principal-scoped replay.
 * - Safe adjacent-update coalescing (never merging across `create`, `delete`,
 *   `in_flight`, or `needs_reconciliation`).
 * - Restart `in_flight -> needs_reconciliation` upgrade persisted back to
 *   storage, plus `UnknownCommit` suspension (zero blind replay).
 */
export class OutboxManager implements PendingSource {
  #entries: PendingWrite[] = [];
  #snapshot: readonly PendingWrite[] = EMPTY_PENDING;
  #listeners = new Set<() => void>();
  #principalListeners = new Map<
    string,
    { snapshot: readonly PendingWrite[]; listeners: Set<() => void> }
  >();
  #reconciledCommitted = 0;
  #reconciledRolledBack = 0;
  #opChain: Promise<void> = Promise.resolve();
  readonly #persistence: OutboxPersistence;
  readonly #mergeUpdatePayload: UpdatePayloadMerger;
  readonly #onOptimisticChange?: (entries: readonly PendingWrite[]) => void;

  readonly pending: PendingReadable;

  constructor(options: OutboxManagerOptions = {}) {
    this.#persistence = options.persistence ?? createMemoryOutboxPersistence();
    this.#mergeUpdatePayload =
      options.mergeUpdatePayload ?? defaultMergeUpdatePayloads;
    this.#onOptimisticChange = options.onOptimisticChange;
    this.pending = {
      subscribe: (listener) => {
        this.#listeners.add(listener);
        return () => {
          this.#listeners.delete(listener);
        };
      },
      getSnapshot: () => this.#snapshot,
    };
  }

  get reconciledCommittedCount(): number {
    return this.#reconciledCommitted;
  }

  get reconciledRolledBackCount(): number {
    return this.#reconciledRolledBack;
  }

  getEntries(): readonly PendingWrite[] {
    return this.#snapshot;
  }

  pendingForPrincipal(principalId: string): readonly PendingWrite[] {
    return this.#entries.filter((e) => e.principal_id === principalId);
  }

  pendingForTable(principalId: string, table: string): readonly PendingWrite[] {
    return this.#entries.filter(
      (e) => e.principal_id === principalId && e.table === table,
    );
  }

  needsReconciliation(principalId?: string): readonly PendingWrite[] {
    return this.#entries.filter(
      (e) =>
        e.status === "needs_reconciliation" &&
        (principalId === undefined || e.principal_id === principalId),
    );
  }

  /** Returns a principal-scoped `PendingReadable` handle for UI bindings. */
  pendingReadableForPrincipal(principalId: string): PendingReadable {
    const getOrCreateBucket = () => {
      let bucket = this.#principalListeners.get(principalId);
      if (!bucket) {
        const filtered = this.#entries.filter(
          (e) => e.principal_id === principalId,
        );
        bucket = {
          snapshot:
            filtered.length === 0 ? EMPTY_PENDING : Object.freeze(filtered),
          listeners: new Set(),
        };
        this.#principalListeners.set(principalId, bucket);
      }
      return bucket;
    };
    return {
      subscribe: (listener) => {
        const bucket = getOrCreateBucket();
        bucket.listeners.add(listener);
        return () => {
          bucket.listeners.delete(listener);
          if (bucket.listeners.size === 0) {
            this.#principalListeners.delete(principalId);
          }
        };
      },
      getSnapshot: () => {
        const existing = this.#principalListeners.get(principalId);
        if (existing) return existing.snapshot;
        const filtered = this.#entries.filter(
          (e) => e.principal_id === principalId,
        );
        return filtered.length === 0 ? EMPTY_PENDING : Object.freeze(filtered);
      },
    };
  }

  /** Serializes all async state transitions through a single FIFO promise chain. */
  #runSerialized<R>(fn: () => Promise<R>): Promise<R> {
    const next = this.#opChain.then(fn, fn);
    this.#opChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * Loads persisted entries from storage. Any entry found with
   * `in_flight === true || status === "in_flight"` is upgraded to
   * `status: "needs_reconciliation", in_flight: false` and persisted back to
   * storage so restarts never blindly replay writes with unknown commit state.
   */
  load(): Promise<readonly PendingWrite[]> {
    return this.#runSerialized(async () => {
      const loaded = await this.#persistence.load();
      if (!loaded) {
        this.#replaceEntries([]);
        return this.#snapshot;
      }
      const decoded = decodeOutboxEnvelopeV1(loaded, { upgradeInFlight: true });
      const upgraded = decoded.entries.some(
        (e, idx) =>
          loaded.entries[idx]?.status !== e.status ||
          loaded.entries[idx]?.in_flight !== e.in_flight,
      );
      if (upgraded) {
        await this.#persist(decoded.entries);
      }
      this.#replaceEntries([...decoded.entries]);
      return this.#snapshot;
    });
  }

  /**
   * Enqueues a write with strict serialization, wire validation,
   * persist-before-optimistic-display, and safe adjacent-update coalescing.
   */
  enqueue(input: EnqueueWriteInput): Promise<PendingWrite> {
    return this.#runSerialized(async () => {
      if (
        !input.op_id.trim() ||
        !input.principal_id.trim() ||
        !input.table.trim()
      ) {
        throw new StoreError(
          "InvalidKey",
          "op_id, principal_id, and table must be non-empty",
        );
      }
      if (this.#entries.some((e) => e.op_id === input.op_id)) {
        throw new StoreError("InvalidOverlay", "duplicate op_id");
      }
      if (input.record_id_pb !== null) {
        if (
          input.record_id_pb.length === 0 ||
          !isValidStandardBase64(input.record_id_pb)
        ) {
          throw new StoreError("InvalidOverlay", "invalid record_id_pb base64");
        }
        const decodedRid = decodeProtoRecordIdValue(
          decodeBase64(input.record_id_pb),
        );
        if (!decodedRid || decodedRid.table !== input.table) {
          throw new StoreError(
            "InvalidOverlay",
            "record_id_pb must decode to a Protobuf Value.RecordId matching table",
          );
        }
      }
      if (!isValidStandardBase64(input.payload_pb)) {
        throw new StoreError("InvalidOverlay", "invalid payload_pb base64");
      }
      if (
        input.kind !== "delete" &&
        decodeProtoObjectBase64(input.payload_pb) === null
      ) {
        throw new StoreError(
          "InvalidOverlay",
          "non-delete payload_pb must decode to a Protobuf Value.Object",
        );
      }

      const normalized: PendingWrite = Object.freeze({
        op_id: input.op_id,
        principal_id: input.principal_id,
        table: input.table,
        record_id_pb: input.record_id_pb,
        kind: input.kind,
        payload_pb: input.payload_pb,
        clear_fields: Object.freeze([...(input.clear_fields ?? [])]),
        status: "queued" as const,
        in_flight: false,
        created_at_ms: input.created_at_ms ?? Date.now(),
      });

      const candidate = [...this.#entries];
      let resultEntry = normalized;

      // Safe coalescing: ONLY merge an update into the latest entry for the same
      // `(principal_id, table, record_id_pb)` when that entry is ALSO an unsent
      // queued `update` (`status === "queued" && !in_flight`). Stop immediately
      // upon seeing any `create`, `delete`, `in_flight`, or `needs_reconciliation`
      // entry for that record.
      if (normalized.kind === "update" && normalized.record_id_pb !== null) {
        for (let i = candidate.length - 1; i >= 0; i--) {
          const prev = candidate[i]!;
          if (
            prev.principal_id !== normalized.principal_id ||
            prev.table !== normalized.table ||
            prev.record_id_pb !== normalized.record_id_pb
          ) {
            continue;
          }
          if (
            !prev.in_flight &&
            prev.status === "queued" &&
            prev.kind === "update"
          ) {
            const mergedPayload = this.#mergeUpdatePayload(
              prev.payload_pb,
              normalized.payload_pb,
              prev.clear_fields,
              normalized.clear_fields,
            );
            const merged: PendingWrite = Object.freeze({
              op_id: prev.op_id,
              principal_id: prev.principal_id,
              table: prev.table,
              record_id_pb: prev.record_id_pb,
              kind: "update" as const,
              payload_pb: mergedPayload.payload_pb,
              clear_fields: Object.freeze([...mergedPayload.clear_fields]),
              status: "queued" as const,
              in_flight: false,
              created_at_ms: prev.created_at_ms,
            });
            candidate[i] = merged;
            resultEntry = merged;
            // Persist BEFORE mutating in-memory state / optimistic overlays!
            await this.#persist(candidate);
            this.#replaceEntries(candidate);
            return resultEntry;
          }
          // Encountered non-coalesceable entry for same record.
          break;
        }
      }

      candidate.push(normalized);
      // Persist BEFORE mutating in-memory state / optimistic overlays!
      await this.#persist(candidate);
      this.#replaceEntries(candidate);
      return resultEntry;
    });
  }

  /** Verifies whether `opId` may be dispatched by `principalId`. */
  verifyDispatchable(principalId: string, opId: string): boolean {
    const entry = this.#entries.find((e) => e.op_id === opId);
    if (!entry) return false;
    if (entry.principal_id !== principalId) {
      throw new StoreError(
        "PrincipalMismatch",
        "outbox op belongs to a different principal",
      );
    }
    if (entry.status === "needs_reconciliation") {
      throw new StoreError(
        "UnknownCommitSuspended",
        "write suspended for reconciliation; blind replay is forbidden",
      );
    }
    return entry.status === "queued" && !entry.in_flight;
  }

  /**
   * Transitions ONLY queued, non-in-flight writes belonging to `principalId`
   * into `in_flight` and persists before returning them.
   * Never returns writes from another principal or `needs_reconciliation` entries.
   */
  drain(principalId: string): Promise<readonly PendingWrite[]> {
    return this.#runSerialized(async () => {
      if (!principalId.trim()) {
        throw new StoreError("InvalidKey", "principalId must not be empty");
      }
      const batch: PendingWrite[] = [];
      const candidate = this.#entries.map((entry) => {
        if (
          entry.principal_id === principalId &&
          entry.status === "queued" &&
          !entry.in_flight
        ) {
          const next: PendingWrite = Object.freeze({
            ...entry,
            status: "in_flight" as const,
            in_flight: true,
          });
          batch.push(next);
          return next;
        }
        return entry;
      });

      if (batch.length === 0) {
        return [];
      }
      await this.#persist(candidate);
      this.#replaceEntries(candidate);
      return Object.freeze(batch);
    });
  }

  /**
   * Records a dispatch outcome for an in-flight op.
   * Law 5: `UnknownCommit` OR any `write_state !== "None"` suspends the op into
   * `needs_reconciliation` (`in_flight: false`) instead of blindly retrying.
   */
  onDispatchResult<T = unknown>(
    opId: string,
    result: DispatchResult<T>,
  ): Promise<OutboxDispatchOutcome<T>> {
    return this.#runSerialized(async () => {
      const idx = this.#entries.findIndex((e) => e.op_id === opId);
      if (idx === -1) {
        return { status: "not_found", op_id: opId };
      }
      const target = this.#entries[idx]!;
      if (target.status === "needs_reconciliation") {
        throw new StoreError(
          "UnknownCommitSuspended",
          "cannot report dispatch result for an op awaiting reconciliation",
        );
      }
      if (target.status !== "in_flight" || !target.in_flight) {
        throw new StoreError("InvalidOverlay", "op is not currently in_flight");
      }

      if (result.ok) {
        const candidate = this.#entries.filter((e) => e.op_id !== opId);
        await this.#persist(candidate);
        this.#replaceEntries(candidate);
        return { status: "committed", op_id: opId, value: result.value };
      }

      const err: DbError = Object.freeze({ ...result.error });
      if (err.kind === "UnknownCommit" || err.write_state !== "None") {
        const candidate = this.#entries.map((entry) =>
          entry.op_id === opId
            ? Object.freeze({
                ...entry,
                status: "needs_reconciliation" as const,
                in_flight: false,
              })
            : entry,
        );
        await this.#persist(candidate);
        this.#replaceEntries(candidate);
        return {
          status: "suspended_for_reconciliation",
          op_id: opId,
          error: err,
        };
      }

      const candidate = this.#entries.filter((e) => e.op_id !== opId);
      await this.#persist(candidate);
      this.#replaceEntries(candidate);
      return { status: "rolled_back", op_id: opId, error: err };
    });
  }

  /**
   * Explicitly resolves a `needs_reconciliation` write after independent
   * server observation.
   */
  reconcileResolved(opId: string, committed: boolean): Promise<boolean> {
    return this.#runSerialized(async () => {
      const idx = this.#entries.findIndex(
        (e) => e.op_id === opId && e.status === "needs_reconciliation",
      );
      if (idx === -1) return false;
      const candidate = this.#entries.filter((_, i) => i !== idx);
      await this.#persist(candidate);
      this.#replaceEntries(candidate);
      if (committed) {
        this.#reconciledCommitted += 1;
      } else {
        this.#reconciledRolledBack += 1;
      }
      return true;
    });
  }

  async #persist(entries: readonly PendingWrite[]): Promise<void> {
    try {
      await this.#persistence.save({
        version: STORE_OUTBOX_SCHEMA_VERSION,
        entries,
      });
    } catch (err) {
      if (err instanceof StoreError && err.kind === "StorageFailed") {
        throw err;
      }
      throw new StoreError("StorageFailed", "outbox persistence write failed");
    }
  }

  #replaceEntries(next: PendingWrite[]): void {
    this.#entries = next;
    this.#snapshot = next.length === 0 ? EMPTY_PENDING : Object.freeze([...next]);
    this.#onOptimisticChange?.(this.#snapshot);

    for (const listener of [...this.#listeners]) {
      listener();
    }

    for (const [principalId, bucket] of this.#principalListeners.entries()) {
      const filtered = this.#entries.filter(
        (e) => e.principal_id === principalId,
      );
      if (!deepEqual(bucket.snapshot, filtered)) {
        bucket.snapshot =
          filtered.length === 0 ? EMPTY_PENDING : Object.freeze(filtered);
        for (const listener of [...bucket.listeners]) {
          listener();
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// PrincipalStore: Principal-isolated registry + scoped pending outbox (Law 1)
// ---------------------------------------------------------------------------

export class PrincipalStore implements PendingSource {
  readonly principal_id: string;
  readonly outbox: OutboxManager;
  readonly pending: PendingReadable;
  #queries = new Map<string, QueryStoreHandle<unknown>>();
  #disposed = false;

  constructor(principal_id: string, outbox?: OutboxManager) {
    if (!principal_id || !principal_id.trim()) {
      throw new StoreError("InvalidKey", "principal_id must not be empty");
    }
    this.principal_id = principal_id;
    this.outbox = outbox ?? new OutboxManager();
    this.pending = this.outbox.pendingReadableForPrincipal(principal_id);
  }

  get isDisposed(): boolean {
    return this.#disposed;
  }

  get queryCount(): number {
    return this.#queries.size;
  }

  /** Law 1: Throws `StoreError("PrincipalMismatch")` if `principalId` differs. */
  assertPrincipal(principalId: string): void {
    if (principalId !== this.principal_id) {
      throw new StoreError(
        "PrincipalMismatch",
        "cross-principal store access refused",
      );
    }
  }

  /** Gets or creates a query handle strictly partitioned under this principal. */
  query<T>(
    sql: string,
    options: {
      readonly mode?: RefreshMode;
      readonly bindings?: Readonly<Record<string, unknown>>;
      readonly hooks?: QueryStoreHooks;
    } = {},
  ): QueryStoreHandle<T> {
    if (this.#disposed) {
      throw new StoreError("InvalidKey", "PrincipalStore is disposed");
    }
    const key = makeStoreKey(
      this.principal_id,
      options.mode ?? "Direct",
      sql,
      options.bindings,
    );
    return this.getOrCreateQuery<T>(key, options.hooks);
  }

  getOrCreateQuery<T>(
    key: StoreKey,
    hooks?: QueryStoreHooks,
  ): QueryStoreHandle<T> {
    this.assertPrincipal(key.principal_id);
    if (this.#disposed) {
      throw new StoreError("InvalidKey", "PrincipalStore is disposed");
    }
    const mapKey = serializeStoreKey(key);
    const existing = this.#queries.get(mapKey);
    if (existing && !existing.isDisposed) {
      return existing as QueryStoreHandle<T>;
    }
    const created = new QueryStoreHandle<T>(key, hooks);
    this.#queries.set(mapKey, created as QueryStoreHandle<unknown>);
    return created;
  }

  /** Law 1: Refuses cross-principal snapshot reads with `PrincipalMismatch`. */
  getSnapshotForPrincipal<T = unknown>(
    principalId: string,
    key: StoreKey,
  ): StoreSnapshot<T> | undefined {
    this.assertPrincipal(principalId);
    this.assertPrincipal(key.principal_id);
    const handle = this.#queries.get(serializeStoreKey(key));
    return handle ? (handle.getSnapshot() as StoreSnapshot<T>) : undefined;
  }

  dispose(): void {
    this.#disposed = true;
    for (const q of this.#queries.values()) {
      q.dispose();
    }
    this.#queries.clear();
  }
}

/** Multi-principal partition registry enforcing Law 1 across principals. */
export class StoreRegistry {
  #partitions = new Map<string, PrincipalStore>();
  readonly #outbox: OutboxManager;

  constructor(outbox?: OutboxManager) {
    this.#outbox = outbox ?? new OutboxManager();
  }

  get outbox(): OutboxManager {
    return this.#outbox;
  }

  forPrincipal(principalId: string): PrincipalStore {
    if (!principalId || !principalId.trim()) {
      throw new StoreError("InvalidKey", "principalId must not be empty");
    }
    let store = this.#partitions.get(principalId);
    if (!store || store.isDisposed) {
      store = new PrincipalStore(principalId, this.#outbox);
      this.#partitions.set(principalId, store);
    }
    return store;
  }

  getSnapshotForPrincipal<T = unknown>(
    principalId: string,
    key: StoreKey,
  ): StoreSnapshot<T> | undefined {
    if (key.principal_id !== principalId) {
      throw new StoreError(
        "PrincipalMismatch",
        "cross-principal snapshot access refused",
      );
    }
    const store = this.#partitions.get(principalId);
    if (!store) return undefined;
    return store.getSnapshotForPrincipal<T>(principalId, key);
  }

  disposePrincipal(principalId: string): boolean {
    const store = this.#partitions.get(principalId);
    if (!store) return false;
    store.dispose();
    this.#partitions.delete(principalId);
    return true;
  }

  disposeAll(): void {
    for (const store of this.#partitions.values()) {
      store.dispose();
    }
    this.#partitions.clear();
  }
}
