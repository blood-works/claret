import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * TypeScript `.ts` Surqlize schema host (`M09`).
 *
 * Dynamically loads a `.ts` schema module (supporting `{ toDDL() }`,
 * `{ define() }`, and Surqlize-style exported table/edge definitions),
 * serializes canonical SurrealQL DDL to a private temp file, invokes
 * `claret surqlize validate|plan|diff` (or offline `claret plan` when a before
 * schema is given), cleans up temp files in `finally`, and never leaks
 * credentials into logs, returned args, or errors.
 */

export interface DdlCapable {
  toDDL(): string | readonly string[];
}

export interface DefineCapable {
  readonly kind: string;
  define(): string | readonly string[];
}

export interface SurqlizeFieldDescriptor {
  readonly type?: string;
  readonly surqlType?: string;
  readonly optional?: boolean;
  readonly flexible?: boolean;
  readonly readonly?: boolean;
  readonly default?: string;
  readonly assert?: string;
  readonly value?: string;
  readonly comment?: string;
}

export interface SurqlizeIndexDescriptor {
  readonly fields?: readonly string[];
  readonly columns?: readonly string[];
  readonly unique?: boolean;
}

export interface SurqlizeTableLike {
  readonly tb: string;
  readonly fields: Readonly<Record<string, string | SurqlizeFieldDescriptor>>;
  readonly from?: string | readonly string[];
  readonly to?: string | readonly string[];
  readonly ddl?: {
    readonly schemafull?: boolean;
    readonly drop?: boolean;
    readonly enforced?: boolean;
    readonly comment?: string;
    readonly indexes?: Readonly<Record<string, SurqlizeIndexDescriptor>>;
    readonly events?: Readonly<Record<string, { readonly when?: string; readonly then: string }>>;
  };
}

export type TsSchemaDefinition =
  | DdlCapable
  | DefineCapable
  | SurqlizeTableLike;

export interface LoadedTsSchema {
  readonly schemaPath: string;
  readonly definitions: readonly TsSchemaDefinition[];
}

const SAFE_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FIELD_SEGMENT_RE = /^([^[\]]+)((?:\[(?:\*|\$|[0-9]+)\])*)$/;
const UNSAFE_IDENT_CHAR_RE = /[\x00-\x1f\x7f`'";\\\s]/;
const REDACTED_MARKER_RE = /<redacted>|\[redacted\]/i;
const SENSITIVE_AUTH_DDL_RE =
  /\b(?:DEFINE|ALTER)\s+(?:OVERWRITE\s+|IF\s+NOT\s+EXISTS\s+)?(?:ACCESS|USER)\b/i;

function formatIdent(name: string): string {
  if (!name || UNSAFE_IDENT_CHAR_RE.test(name)) {
    throw new Error(`unsafe SurrealQL identifier: ${JSON.stringify(name)}`);
  }
  return SAFE_IDENT_RE.test(name) ? name : `\`${name}\``;
}

/**
 * Strictly parses and formats a SurrealQL field path (`a.b`, `items[*]`,
 * `items[0].name`, `meta[$]`), validating every identifier segment and
 * rejecting arbitrary bracket contents, semicolons, quotes, or control chars.
 */
function formatFieldPath(fieldName: string): string {
  if (!fieldName || /[\x00-\x1f\x7f\s;'"]/.test(fieldName)) {
    throw new Error(`unsafe SurrealQL field path: ${JSON.stringify(fieldName)}`);
  }
  const segments = fieldName.split(".");
  if (segments.some((s) => s.length === 0)) {
    throw new Error(`invalid empty segment in field path: ${JSON.stringify(fieldName)}`);
  }
  return segments
    .map((seg) => {
      const m = FIELD_SEGMENT_RE.exec(seg);
      if (!m) {
        throw new Error(
          `invalid SurrealQL field path segment: ${JSON.stringify(seg)}`,
        );
      }
      const base = m[1]!;
      const indices = m[2] ?? "";
      return `${formatIdent(base)}${indices}`;
    })
    .join(".");
}

/**
 * Escapes a single-quoted SurrealQL string literal safely: escapes `\` -> `\\`
 * FIRST before `'` -> `\'`, escapes newlines/tabs, and rejects NUL/control chars.
 */
export function escapeSurqlSingleQuoted(raw: string): string {
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(raw)) {
    throw new Error("refusing control characters in SurrealQL string literal");
  }
  return raw
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
}

function isDdlCapable(value: unknown): value is DdlCapable {
  return Boolean(
    value &&
      typeof value === "object" &&
      typeof (value as Record<string, unknown>).toDDL === "function",
  );
}

function isDefineCapable(value: unknown): value is DefineCapable {
  return Boolean(
    value &&
      typeof value === "object" &&
      typeof (value as Record<string, unknown>).kind === "string" &&
      typeof (value as Record<string, unknown>).define === "function",
  );
}

function isSurqlizeTableLike(value: unknown): value is SurqlizeTableLike {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.tb === "string" &&
    rec.tb.trim().length > 0 &&
    rec.fields !== null &&
    typeof rec.fields === "object" &&
    !Array.isArray(rec.fields)
  );
}

function isDefinition(value: unknown): value is TsSchemaDefinition {
  return (
    isDdlCapable(value) ||
    isDefineCapable(value) ||
    isSurqlizeTableLike(value)
  );
}

function collectDefinitions(
  value: unknown,
  into: TsSchemaDefinition[],
  visited: Set<object>,
): void {
  if (!value || typeof value !== "object") return;
  if (visited.has(value)) return;
  visited.add(value);

  if (isDefinition(value)) {
    if (!into.includes(value)) into.push(value);
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) collectDefinitions(item, into, visited);
    return;
  }

  for (const nested of Object.values(value as Record<string, unknown>)) {
    collectDefinitions(nested, into, visited);
  }
}

let importNonce = 0;

/**
 * Dynamically loads a `.ts` (or `.mts`/`.js`) Surqlize schema module and
 * collects all exported definitions (named exports, default exports, arrays,
 * or grouped schema objects, deduplicated by reference).
 */
export async function loadTsSchemaModule(
  schemaPath: string,
): Promise<LoadedTsSchema> {
  const absPath = resolve(schemaPath);
  if (!existsSync(absPath)) {
    throw new Error(`TypeScript schema file not found: ${absPath}`);
  }
  const url = `${pathToFileURL(absPath).href}?claret_host=${Date.now()}_${++importNonce}`;
  const mod = (await import(url)) as Record<string, unknown>;
  const found: TsSchemaDefinition[] = [];
  const visited = new Set<object>();

  for (const exported of Object.values(mod)) {
    collectDefinitions(exported, found, visited);
  }

  if (found.length === 0) {
    throw new Error(
      `${absPath} exports no schema definitions (expected { toDDL() }, { define() }, or table/edge schemas)`,
    );
  }

  return Object.freeze({
    schemaPath: absPath,
    definitions: Object.freeze(found),
  });
}

function normalizeStatement(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return trimmed.endsWith(";") ? trimmed : `${trimmed};`;
}

function renderTableLike(def: SurqlizeTableLike): string[] {
  const statements: string[] = [];
  const ddl = def.ddl ?? {};
  const tableIdent = formatIdent(def.tb);

  const tableParts = ["DEFINE TABLE", tableIdent];
  if (def.from !== undefined && def.to !== undefined) {
    const inTables = (Array.isArray(def.from) ? def.from : [def.from])
      .map(formatIdent)
      .join(" | ");
    const outTables = (Array.isArray(def.to) ? def.to : [def.to])
      .map(formatIdent)
      .join(" | ");
    tableParts.push("TYPE RELATION IN", inTables, "OUT", outTables);
    if (ddl.enforced) tableParts.push("ENFORCED");
  } else {
    tableParts.push("TYPE NORMAL");
  }
  if (ddl.drop) tableParts.push("DROP");
  tableParts.push(ddl.schemafull === false ? "SCHEMALESS" : "SCHEMAFULL");
  if (ddl.comment) {
    tableParts.push("COMMENT", `'${escapeSurqlSingleQuoted(ddl.comment)}'`);
  }
  statements.push(`${tableParts.join(" ")};`);

  for (const fieldName of Object.keys(def.fields).sort()) {
    if (fieldName === "id") continue;
    const rawDesc = def.fields[fieldName];
    if (!rawDesc) continue;
    const desc: SurqlizeFieldDescriptor =
      typeof rawDesc === "string" ? { type: rawDesc } : rawDesc;
    const baseType = desc.surqlType ?? desc.type ?? "any";
    const fieldType =
      desc.optional && !baseType.startsWith("option<")
        ? `option<${baseType}>`
        : baseType;
    const parts = [
      "DEFINE FIELD",
      formatFieldPath(fieldName),
      "ON TABLE",
      tableIdent,
      "TYPE",
      fieldType,
    ];
    if (desc.flexible) parts.push("FLEXIBLE");
    if (desc.default !== undefined) parts.push("DEFAULT", desc.default);
    if (desc.value !== undefined) parts.push("VALUE", desc.value);
    if (desc.readonly) parts.push("READONLY");
    if (desc.assert !== undefined) parts.push("ASSERT", desc.assert);
    if (desc.comment) {
      parts.push("COMMENT", `'${escapeSurqlSingleQuoted(desc.comment)}'`);
    }
    statements.push(`${parts.join(" ")};`);
  }

  for (const indexName of Object.keys(ddl.indexes ?? {}).sort()) {
    const idx = ddl.indexes![indexName]!;
    const cols = idx.fields ?? idx.columns ?? [];
    if (cols.length === 0) continue;
    const parts = [
      "DEFINE INDEX",
      formatIdent(indexName),
      "ON TABLE",
      tableIdent,
      "FIELDS",
      cols.map(formatFieldPath).join(", "),
    ];
    if (idx.unique) parts.push("UNIQUE");
    statements.push(`${parts.join(" ")};`);
  }

  for (const eventName of Object.keys(ddl.events ?? {}).sort()) {
    const ev = ddl.events![eventName]!;
    const parts = [
      "DEFINE EVENT",
      formatIdent(eventName),
      "ON TABLE",
      tableIdent,
    ];
    if (ev.when) parts.push("WHEN", ev.when);
    parts.push("THEN", ev.then);
    statements.push(`${parts.join(" ")};`);
  }

  return statements;
}

export interface ExportSchemaDdlOptions {
  /** Refuses sensitive `DEFINE`/`ALTER` `ACCESS`/`USER` DDL unless explicitly allowed. */
  readonly allowSensitiveAuthDdl?: boolean;
}

/**
 * Serializes loaded `.ts` schema definitions into canonical, deterministic
 * SurrealQL DDL, refusing empty output, redacted markers, and (by default)
 * sensitive `ACCESS`/`USER` DDL.
 */
export function exportSchemaDdl(
  input: LoadedTsSchema | readonly TsSchemaDefinition[],
  options: ExportSchemaDdlOptions = {},
): string {
  const definitions = Array.isArray(input)
    ? input
    : (input as LoadedTsSchema).definitions;

  const rawStatements: string[] = [];
  for (const def of definitions) {
    if (isDdlCapable(def)) {
      const rendered = def.toDDL();
      const list = Array.isArray(rendered) ? rendered : [rendered];
      for (const item of list) {
        const stmt = normalizeStatement(String(item));
        if (stmt) rawStatements.push(stmt);
      }
    } else if (isDefineCapable(def)) {
      const rendered = def.define();
      const list = Array.isArray(rendered) ? rendered : [rendered];
      for (const item of list) {
        const stmt = normalizeStatement(String(item));
        if (stmt) rawStatements.push(stmt);
      }
    } else if (isSurqlizeTableLike(def)) {
      rawStatements.push(...renderTableLike(def));
    }
  }

  if (rawStatements.length === 0) {
    throw new Error("exported schema DDL is empty");
  }

  const combined = `${rawStatements.join("\n")}\n`;
  if (REDACTED_MARKER_RE.test(combined)) {
    throw new Error("refusing schema DDL containing redacted markers");
  }
  if (!options.allowSensitiveAuthDdl && SENSITIVE_AUTH_DDL_RE.test(combined)) {
    throw new Error(
      "refusing sensitive DEFINE/ALTER ACCESS or USER DDL in schema host export",
    );
  }
  return combined;
}

// ---------------------------------------------------------------------------
// Credential Redaction & Claret CLI Execution
// ---------------------------------------------------------------------------

const SENSITIVE_VALUE_FLAGS = new Set([
  "-p",
  "--password",
  "--pass",
  "--token",
]);

/** Masks sensitive credential flag values so secrets never appear in logs or errors. */
export function redactSensitiveArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (SENSITIVE_VALUE_FLAGS.has(arg)) {
      out.push(arg);
      if (i + 1 < args.length) {
        out.push("<redacted>");
        i += 1;
      }
      continue;
    }
    const eqIdx = arg.indexOf("=");
    if (eqIdx !== -1 && SENSITIVE_VALUE_FLAGS.has(arg.slice(0, eqIdx))) {
      out.push(`${arg.slice(0, eqIdx)}=<redacted>`);
      continue;
    }
    out.push(arg);
  }
  return out;
}

function scrubSecrets(text: string, secrets: readonly string[]): string {
  let scrubbed = text;
  for (const secret of secrets) {
    if (secret.length > 0) {
      scrubbed = scrubbed.split(secret).join("<redacted>");
    }
  }
  return scrubbed;
}

export type ClaretSurqlizeCommand = "validate" | "plan" | "diff";

export interface RunClaretSurqlizeOptions {
  /** Path to the `.ts` schema file. */
  readonly schemaPath: string;
  /** Claret Surqlize subcommand (`validate`, `plan`, or `diff`). */
  readonly command: ClaretSurqlizeCommand;
  /** Path to compiled `claret` binary. Default: `'claret'`. */
  readonly binary?: string;
  /** Working directory for `claret`. */
  readonly cwd?: string;
  /** Optional `before` `.ts` or `.surql` schema file for offline `claret plan` review. */
  readonly beforeSchemaPath?: string;
  /** Rollout ID used with offline `beforeSchemaPath` review planning. Default: `'ts-schema-plan'`. */
  readonly rolloutId?: string;
  /** Optional live connection parameters for `claret surqlize plan|diff`. */
  readonly url?: string;
  readonly namespace?: string;
  readonly database?: string;
  readonly username?: string;
  readonly password?: string;
  readonly removeMissing?: boolean;
  readonly env?: Readonly<Record<string, string>>;
  readonly extraArgs?: readonly string[];
  readonly timeoutMs?: number;
  /** Optional test hook invoked with the temp directory path before cleanup. */
  readonly onTempDirCreated?: (tempDir: string) => void;
}

export interface ClaretSurqlizeResult {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly command: ClaretSurqlizeCommand;
  readonly ddl: string;
  /** Redacted CLI argv (never contains passwords or tokens). */
  readonly redactedArgs: readonly string[];
  readonly stdout: string;
  readonly stderr: string;
  readonly json?: unknown;
}

/**
 * Loads a `.ts` schema file, exports canonical SurrealQL DDL to a private
 * temporary file, executes `claret surqlize validate|plan|diff` (or offline
 * `claret plan` when `beforeSchemaPath` is provided without a live `url`),
 * guarantees temp directory cleanup in `finally`, and redacts all credentials.
 */
export async function runClaretSurqlizeWithTsSchema(
  options: RunClaretSurqlizeOptions,
): Promise<ClaretSurqlizeResult> {
  const loaded = await loadTsSchemaModule(options.schemaPath);
  const ddl = exportSchemaDdl(loaded);

  const tempDir = mkdtempSync(join(tmpdir(), "claret-ts-schema-"));
  options.onTempDirCreated?.(tempDir);

  const secrets: string[] = [];
  if (options.password) secrets.push(options.password);
  if (options.env?.SURREAL_PASSWORD) secrets.push(options.env.SURREAL_PASSWORD);
  if (process.env.SURREAL_PASSWORD) secrets.push(process.env.SURREAL_PASSWORD);
  if (options.extraArgs) {
    for (let i = 0; i < options.extraArgs.length; i++) {
      const arg = options.extraArgs[i]!;
      if (SENSITIVE_VALUE_FLAGS.has(arg) && i + 1 < options.extraArgs.length) {
        const val = options.extraArgs[i + 1]!;
        if (val) secrets.push(val);
        i += 1;
      } else {
        const eqIdx = arg.indexOf("=");
        if (eqIdx !== -1 && SENSITIVE_VALUE_FLAGS.has(arg.slice(0, eqIdx))) {
          const val = arg.slice(eqIdx + 1);
          if (val) secrets.push(val);
        }
      }
    }
  }

  try {
    const schemaFile = join(tempDir, "schema.surql");
    writeFileSync(schemaFile, ddl, { encoding: "utf8", mode: 0o600 });

    const binary = options.binary ?? "claret";
    const args: string[] = [];

    if (
      options.command === "plan" &&
      options.beforeSchemaPath !== undefined &&
      options.url === undefined
    ) {
      // Offline before/after review planning via `claret plan <id> <before> <after>`.
      let beforeFile: string;
      if (
        options.beforeSchemaPath.endsWith(".ts") ||
        options.beforeSchemaPath.endsWith(".mts")
      ) {
        const beforeLoaded = await loadTsSchemaModule(options.beforeSchemaPath);
        const beforeDdl = exportSchemaDdl(beforeLoaded);
        beforeFile = join(tempDir, "before.surql");
        writeFileSync(beforeFile, beforeDdl, { encoding: "utf8", mode: 0o600 });
      } else {
        beforeFile = resolve(options.beforeSchemaPath);
      }
      args.push(
        "plan",
        options.rolloutId ?? "ts-schema-plan",
        beforeFile,
        schemaFile,
      );
    } else {
      args.push("surqlize", options.command, "--json", "--schema", schemaFile);
      if (options.url) args.push("--url", options.url);
      if (options.namespace) args.push("--namespace", options.namespace);
      if (options.database) args.push("--database", options.database);
      if (options.username) args.push("--username", options.username);
      if (options.removeMissing) args.push("--remove-missing");
      if (options.extraArgs) args.push(...options.extraArgs);
    }

    // Pass password via `SURREAL_PASSWORD` (matching `lib/project.blood:1834`)
    // rather than process argv so it never appears in `ps` output or diagnostics.
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...options.env,
    };
    if (options.password !== undefined) {
      childEnv.SURREAL_PASSWORD = options.password;
    }

    const proc = spawnSync(binary, args, {
      cwd: options.cwd,
      env: childEnv,
      encoding: "utf8",
      timeout: options.timeoutMs ?? 30_000,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const redactedArgs = Object.freeze(redactSensitiveArgs(args));

    if (proc.error) {
      throw new Error(
        `failed to execute ${binary}: ${scrubSecrets(proc.error.message, secrets)}`,
      );
    }

    const stdout = scrubSecrets((proc.stdout ?? "").trim(), secrets);
    const stderr = scrubSecrets((proc.stderr ?? "").trim(), secrets);
    const exitCode = proc.status ?? 1;

    let parsedJson: unknown = undefined;
    if (stdout.startsWith("{") || stdout.startsWith("[")) {
      try {
        parsedJson = JSON.parse(stdout);
      } catch {
        // Leave json undefined if stdout isn't valid JSON.
      }
    }

    return Object.freeze({
      ok: exitCode === 0,
      exitCode,
      command: options.command,
      ddl,
      redactedArgs,
      stdout,
      stderr,
      json: parsedJson,
    });
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
