import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  escapeSurqlSingleQuoted,
  exportSchemaDdl,
  loadTsSchemaModule,
  redactSensitiveArgs,
  runClaretSurqlizeWithTsSchema,
} from "../src/ts-schema-host.ts";

const CLARET_BIN = path.resolve(import.meta.dir, "../../../build/claret");
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "claret-ts-host-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("M09 .ts Surqlize schema host (loadTsSchemaModule & exportSchemaDdl)", () => {
  test("loads { toDDL() }, Surqlize-style table exports, and deduplicates default-bundled exports", async () => {
    const dir = makeTempDir();
    const schemaPath = path.join(dir, "schema.ts");
    writeFileSync(
      schemaPath,
      `
export const user = {
  tb: "user",
  fields: {
    name: { type: "string" },
    email: { type: "string", optional: true },
  },
  ddl: {
    schemafull: true,
    indexes: {
      idx_user_email: { fields: ["email"], unique: true },
    },
  },
};

export const auditBundle = {
  toDDL() {
    return [
      "DEFINE TABLE audit TYPE NORMAL SCHEMAFULL",
      "DEFINE FIELD action ON TABLE audit TYPE string;",
    ];
  },
};

// Re-exporting \`user\` in default object must NOT duplicate DEFINE TABLE user!
export default { user, auditBundle };
`,
      "utf8",
    );

    const loaded = await loadTsSchemaModule(schemaPath);
    expect(loaded.definitions).toHaveLength(2);

    const ddl = exportSchemaDdl(loaded);
    const tableMatches = ddl.match(/DEFINE TABLE user\b/g) ?? [];
    expect(tableMatches).toHaveLength(1);
    expect(ddl).toContain("DEFINE TABLE user TYPE NORMAL SCHEMAFULL;");
    expect(ddl).toContain("DEFINE FIELD name ON TABLE user TYPE string;");
    expect(ddl).toContain(
      "DEFINE FIELD email ON TABLE user TYPE option<string>;",
    );
    expect(ddl).toContain(
      "DEFINE INDEX idx_user_email ON TABLE user FIELDS email UNIQUE;",
    );
    expect(ddl).toContain("DEFINE TABLE audit TYPE NORMAL SCHEMAFULL;");
    expect(ddl).toContain("DEFINE FIELD action ON TABLE audit TYPE string;");
  });

  test("refuses empty modules, redacted markers, and sensitive ACCESS/USER DDL", async () => {
    const dir = makeTempDir();
    const emptyFile = path.join(dir, "empty.ts");
    writeFileSync(emptyFile, "export const version = 1;\n", "utf8");
    await expect(loadTsSchemaModule(emptyFile)).rejects.toThrow(
      /exports no schema definitions/,
    );

    expect(() =>
      exportSchemaDdl([
        { toDDL: () => "DEFINE FIELD token ON TABLE user DEFAULT '<redacted>';" },
      ]),
    ).toThrow(/redacted markers/);

    expect(() =>
      exportSchemaDdl([
        { toDDL: () => "DEFINE USER admin ON DATABASE PASSWORD 'secret';" },
      ]),
    ).toThrow(/ACCESS or USER/);
  });

  test("escapes valid indexed field paths and COMMENT backslashes safely while rejecting injection", () => {
    const ddl = exportSchemaDdl([
      {
        tb: "order",
        fields: {
          "items[*]": "object",
          "items[0].name": {
            type: "string",
            comment: "it's a \\ path ending with \\",
          },
          "meta[$]": "string",
        },
        ddl: {
          schemafull: true,
          comment: "table's \\ comment\nline2",
        },
      },
    ]);
    expect(ddl).toContain(
      "DEFINE TABLE order TYPE NORMAL SCHEMAFULL COMMENT 'table\\'s \\\\ comment\\nline2';",
    );
    expect(ddl).toContain("DEFINE FIELD items[*] ON TABLE order TYPE object;");
    expect(ddl).toContain(
      "DEFINE FIELD items[0].name ON TABLE order TYPE string COMMENT 'it\\'s a \\\\ path ending with \\\\';",
    );
    expect(ddl).toContain("DEFINE FIELD meta[$] ON TABLE order TYPE string;");
    expect(escapeSurqlSingleQuoted("a\\'b")).toBe("a\\\\\\'b");

    // Malicious / invalid field paths MUST be rejected
    expect(() =>
      exportSchemaDdl([
        {
          tb: "order",
          fields: { "items[0]; REMOVE TABLE order;--": "string" },
        },
      ]),
    ).toThrow(/unsafe SurrealQL field path|invalid SurrealQL field path/);

    expect(() =>
      exportSchemaDdl([
        {
          tb: "order",
          fields: { "items[foo]": "string" },
        },
      ]),
    ).toThrow(/invalid SurrealQL field path segment/);

    expect(() =>
      exportSchemaDdl([
        {
          tb: "order",
          fields: { "a..b": "string" },
        },
      ]),
    ).toThrow(/empty segment/);
  });

  test("redacts sensitive CLI flags cleanly", () => {
    expect(
      redactSensitiveArgs([
        "surqlize",
        "plan",
        "--username",
        "root",
        "--password",
        "super_secret",
        "--token=tok_123",
        "-p",
        "pw2",
      ]),
    ).toEqual([
      "surqlize",
      "plan",
      "--username",
      "root",
      "--password",
      "<redacted>",
      "--token=<redacted>",
      "-p",
      "<redacted>",
    ]);
  });
});

describe("M09 end-to-end against real compiled claret binary", () => {
  test("runs real `claret surqlize validate` from a .ts schema and deletes temp dir in finally", async () => {
    expect(existsSync(CLARET_BIN)).toBe(true);
    const dir = makeTempDir();
    const schemaPath = path.join(dir, "valid_schema.ts");
    writeFileSync(
      schemaPath,
      `
export const note = {
  tb: "note",
  fields: {
    title: "string",
    done: { type: "bool", default: "false" },
  },
  ddl: {
    schemafull: true,
  },
};
`,
      "utf8",
    );

    let createdTempDir = "";
    const result = await runClaretSurqlizeWithTsSchema({
      schemaPath,
      command: "validate",
      binary: CLARET_BIN,
      onTempDirCreated: (d) => {
        createdTempDir = d;
        expect(existsSync(d)).toBe(true);
      },
    });

    expect(createdTempDir.length).toBeGreaterThan(0);
    // Temp directory MUST be cleaned up in `finally`!
    expect(existsSync(createdTempDir)).toBe(false);

    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.json).toEqual({
      command: "surqlize validate",
      valid: true,
      definitions: 3,
    });
  });

  test("cleans up temp dir in finally when `claret surqlize validate` fails on invalid DDL", async () => {
    const dir = makeTempDir();
    const badPath = path.join(dir, "invalid_schema.ts");
    writeFileSync(
      badPath,
      `export const broken = { toDDL: () => "NOT VALID SURREALQL !!!" };\n`,
      "utf8",
    );

    let createdTempDir = "";
    const result = await runClaretSurqlizeWithTsSchema({
      schemaPath: badPath,
      command: "validate",
      binary: CLARET_BIN,
      onTempDirCreated: (d) => {
        createdTempDir = d;
      },
    });

    expect(existsSync(createdTempDir)).toBe(false);
    expect(result.ok).toBe(false);
    expect(result.exitCode).not.toBe(0);
  });

  test("runs real `claret plan` (before/after .ts schemas) and `claret surqlize plan` with zero credential leakage", async () => {
    const dir = makeTempDir();
    const beforePath = path.join(dir, "before.ts");
    const afterPath = path.join(dir, "after.ts");

    writeFileSync(
      beforePath,
      `
export const user = {
  tb: "user",
  fields: { name: "string" },
};
`,
      "utf8",
    );
    writeFileSync(
      afterPath,
      `
export const user = {
  tb: "user",
  fields: {
    name: "string",
    email: { type: "string", optional: true },
  },
};
`,
      "utf8",
    );

    // 1. Offline before/after review plan via real `claret plan`
    let reviewTempDir = "";
    const planRes = await runClaretSurqlizeWithTsSchema({
      schemaPath: afterPath,
      beforeSchemaPath: beforePath,
      rolloutId: "m09-add-email",
      command: "plan",
      binary: CLARET_BIN,
      onTempDirCreated: (d) => {
        reviewTempDir = d;
      },
    });
    expect(existsSync(reviewTempDir)).toBe(false);
    expect(planRes.ok).toBe(true);
    expect(planRes.exitCode).toBe(0);
    const planJson = planRes.json as {
      id: string;
      expand: Array<{ key: string; sql: string }>;
      revert: Array<{ key: string; sql: string }>;
    };
    expect(planJson.id).toBe("m09-add-email");
    expect(planJson.expand).toEqual([
      {
        key: "FIELD:4:user:email",
        sql: "DEFINE FIELD email ON TABLE user TYPE option<string>",
      },
    ]);
    expect(planJson.revert).toEqual([
      {
        key: "FIELD:4:user:email",
        sql: "REMOVE FIELD email ON user",
      },
    ]);

    // 2. Real `claret surqlize plan` invocation against unreachable loopback port:
    //    verifies temp cleanup AND strict zero credential leakage!
    const secretPassword = "ultra_secret_password_m09_999";
    let liveTempDir = "";
    const livePlanRes = await runClaretSurqlizeWithTsSchema({
      schemaPath: afterPath,
      command: "plan",
      binary: CLARET_BIN,
      url: "http://127.0.0.1:1",
      namespace: "test",
      database: "dev_m09_host",
      username: "root",
      password: secretPassword,
      onTempDirCreated: (d) => {
        liveTempDir = d;
      },
    });

    expect(existsSync(liveTempDir)).toBe(false);
    expect(livePlanRes.ok).toBe(false);
    expect(livePlanRes.redactedArgs.join(" ")).not.toContain(secretPassword);
    expect(livePlanRes.stdout).not.toContain(secretPassword);
    expect(livePlanRes.stderr).not.toContain(secretPassword);
  });

  test("passes SURREAL_PASSWORD (never SURQLIZE_PASSWORD/SURREALDB_PASSWORD) and scrubs env secrets", async () => {
    const dir = makeTempDir();
    const schemaPath = path.join(dir, "schema.ts");
    writeFileSync(
      schemaPath,
      `export const user = { tb: "user", fields: { name: "string" } };\n`,
      "utf8",
    );

    const probeBin = path.join(dir, "env-probe.sh");
    const envSecret = "env_secret_pw_from_options_env_777";
    const directSecret = "direct_secret_pw_888";
    writeFileSync(
      probeBin,
      `#!/bin/sh
echo "HAS_SURREAL_PW=$([ -n "$SURREAL_PASSWORD" ] && echo yes || echo no)"
echo "HAS_SURQLIZE_PW=$([ -n "$SURQLIZE_PASSWORD" ] && echo yes || echo no)"
echo "HAS_SURREALDB_PW=$([ -n "$SURREALDB_PASSWORD" ] && echo yes || echo no)"
echo "LEAK_TEST=$SURREAL_PASSWORD"
echo "ERR_LEAK=$SURREAL_PASSWORD" >&2
`,
      { mode: 0o755 },
    );

    // 1. options.password -> sets SURREAL_PASSWORD ONLY and scrubs it from stdout/stderr
    const res1 = await runClaretSurqlizeWithTsSchema({
      schemaPath,
      command: "validate",
      binary: probeBin,
      password: directSecret,
    });
    expect(res1.ok).toBe(true);
    expect(res1.stdout).toContain("HAS_SURREAL_PW=yes");
    expect(res1.stdout).toContain("HAS_SURQLIZE_PW=no");
    expect(res1.stdout).toContain("HAS_SURREALDB_PW=no");
    expect(res1.stdout).toContain("LEAK_TEST=<redacted>");
    expect(res1.stderr).toContain("ERR_LEAK=<redacted>");
    expect(res1.stdout).not.toContain(directSecret);
    expect(res1.stderr).not.toContain(directSecret);

    // 2. options.env.SURREAL_PASSWORD is also scrubbed from stdout/stderr
    const res2 = await runClaretSurqlizeWithTsSchema({
      schemaPath,
      command: "validate",
      binary: probeBin,
      env: { SURREAL_PASSWORD: envSecret },
    });
    expect(res2.ok).toBe(true);
    expect(res2.stdout).toContain("HAS_SURREAL_PW=yes");
    expect(res2.stdout).toContain("LEAK_TEST=<redacted>");
    expect(res2.stdout).not.toContain(envSecret);
    expect(res2.stderr).not.toContain(envSecret);
  });
});
