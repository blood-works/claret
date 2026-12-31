import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  checkStatementsWithClaret,
  ConfigurationDriftError,
  createNodeSurqlLoader,
  EMPTY_SURQL_MODULE,
  extractFreeParameters,
  loadSurqlModule,
  renderSurqlModule,
  surqlBunPlugin,
  SurqlModuleError,
  validateConfigurationDrift,
} from "../src/surql-loader.ts";

const CLARET_BIN = path.resolve(import.meta.dir, "../../../build/claret");
const tempDirs: string[] = [];

function makeTempProject(): {
  root: string;
  schemaFile: string;
  queriesDir: string;
} {
  const root = mkdtempSync(path.join(tmpdir(), "claret-surql-loader-"));
  tempDirs.push(root);
  mkdirSync(path.join(root, "database/schema"), { recursive: true });
  mkdirSync(path.join(root, "queries/users"), { recursive: true });
  const schemaFile = path.join(root, "database/schema/01_user.surql");
  writeFileSync(
    schemaFile,
    "DEFINE TABLE user SCHEMAFULL;\nDEFINE FIELD name ON TABLE user TYPE string;\nDEFINE FIELD role ON TABLE user TYPE string;\n",
    "utf8",
  );
  return {
    root,
    schemaFile,
    queriesDir: path.join(root, "queries/users"),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("K45 renderSurqlModule & mapper/loader exact agreement", () => {
  test("extracts free parameters while ignoring locals, comments, strings, and reserved params", () => {
    const sql = [
      "-- $ignored_in_comment",
      "LET $local_prefix = 'literal $not_a_param';",
      "SELECT id, name FROM user WHERE name = $name AND owner = $auth.id AND role = $role AND tag != $local_prefix;",
    ].join("\n");
    expect(extractFreeParameters(sql)).toEqual(["name", "role"]);
  });

  test("TS 7.1 content mapper and runtime loadSurqlModule produce byte-exact identical modules", () => {
    expect(existsSync(CLARET_BIN)).toBe(true);
    const { schemaFile, queriesDir } = makeTempProject();
    const queryFile = path.join(queriesDir, "find_by_name.surql");
    const sql = "SELECT id, name FROM user WHERE name = $name;\n";
    writeFileSync(queryFile, sql, "utf8");

    const fromMapper = renderSurqlModule({
      scope: "users",
      name: "find_by_name",
      file: queryFile,
      sql,
    });
    expect(fromMapper.problems).toEqual([]);
    expect(fromMapper.exportName).toBe("find_by_name");
    expect(fromMapper.params).toEqual(["name"]);

    const fromRuntimeLoader = loadSurqlModule(queryFile, {
      claretBinary: CLARET_BIN,
      schemaPath: schemaFile,
      checkWithClaret: true,
      validateDrift: false,
    });

    expect(fromRuntimeLoader).toBe(fromMapper.text);
    expect(fromRuntimeLoader).toContain("export interface FindByNameParams");
    expect(fromRuntimeLoader).toContain("readonly name: unknown;");
    expect(fromRuntimeLoader).toContain("export const find_by_name:");
    expect(fromRuntimeLoader).toContain("export default find_by_name;");
  });

  test("preserves exact file:line:col diagnostics from real claret statements check", () => {
    const { schemaFile, queriesDir } = makeTempProject();
    const badFile = path.join(queriesDir, "broken_lookup.surql");
    const badSql = "-- header comment\nSELECT id FROM missing_table WHERE name = $name;\n";
    writeFileSync(badFile, badSql, "utf8");

    const diags = checkStatementsWithClaret({
      filePath: badFile,
      schemaPath: schemaFile,
      claretBinary: CLARET_BIN,
    });
    expect(diags.length).toBeGreaterThanOrEqual(1);
    const first = diags[0]!;
    expect(first.code).toBe("undeclaredTable");
    expect(first.file).toBe(badFile);
    expect(first.line).toBe(2);
    expect(first.col).toBe(16);
    expect(first.text).toContain(`${badFile}:2:16:`);

    // Mapper emits EMPTY_SURQL_MODULE on errors so broken files export nothing
    const mapped = renderSurqlModule(
      { scope: "users", name: "broken_lookup", file: badFile, sql: badSql },
      { diagnostics: diags },
    );
    expect(mapped.text).toBe(EMPTY_SURQL_MODULE);
    expect(mapped.problems).toHaveLength(diags.length);

    // Runtime loader throws SurqlModuleError with exact file:line:col span
    let caught: unknown;
    try {
      loadSurqlModule(badFile, {
        claretBinary: CLARET_BIN,
        schemaPath: schemaFile,
        checkWithClaret: true,
        validateDrift: false,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(SurqlModuleError);
    const err = caught as SurqlModuleError;
    expect(err.diagnostics[0]?.line).toBe(2);
    expect(err.diagnostics[0]?.col).toBe(16);
    expect(err.message).toContain(`${badFile}:2:16:`);
  });
});

describe("K45 fail-closed validateConfigurationDrift", () => {
  test("rejects missing tsconfig, extends-only entry, option drift, and surrealkit.toml/SchemaDoc v2 drift", () => {
    const { root, queriesDir } = makeTempProject();

    // Compile real Schema Document v2 via Claret binary
    const compileProc = spawnSync(CLARET_BIN, ["--root", root, "compile", "--json"], {
      encoding: "utf8",
    });
    expect(compileProc.status).toBe(0);
    const schemaDocPath = path.join(root, "database/types/schema.json");
    expect(existsSync(schemaDocPath)).toBe(true);

    writeFileSync(
      path.join(root, "surrealkit.toml"),
      'folder = "database"\n\n[typegen]\njson_out = "database/types/schema.json"\n',
      "utf8",
    );

    // 1. Missing tsconfig.json -> refused
    const missingRes = validateConfigurationDrift({
      tsconfigPath: path.join(root, "tsconfig.json"),
    });
    expect(missingRes.ok).toBe(false);
    expect(missingRes.reason).toContain("missing tsconfig.json");

    // 2. tsconfig with `extends` but no direct contentMappers entry -> refused
    const tsconfigPath = path.join(root, "tsconfig.json");
    writeFileSync(
      tsconfigPath,
      JSON.stringify({ extends: "./tsconfig.base.json", compilerOptions: {} }),
      "utf8",
    );
    const extendsRes = validateConfigurationDrift({ tsconfigPath });
    expect(extendsRes.ok).toBe(false);
    expect(extendsRes.reason).toContain("extends");

    // 3. Valid aligned tsconfig + surrealkit.toml + real Schema Document v2 -> passes!
    const mapperOptions = {
      schema: "database/schema/01_user.surql",
      schemaDocument: "database/types/schema.json",
    };
    writeFileSync(
      tsconfigPath,
      JSON.stringify(
        {
          // JSONC check too!
          contentMappers: [
            { package: "@claret/adapters", options: mapperOptions },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );
    const aligned = validateConfigurationDrift({
      tsconfigPath,
      receivedOptions: mapperOptions,
    });
    expect(aligned.ok).toBe(true);
    expect(aligned.schemaDocumentPath).toBe(schemaDocPath);

    // 4. Received TS options differ from tsconfig.json -> refused!
    const driftedOpts = validateConfigurationDrift({
      tsconfigPath,
      receivedOptions: { schema: "database/schema/other.surql" },
    });
    expect(driftedOpts.ok).toBe(false);
    expect(driftedOpts.reason).toContain("configurationDrift");

    // 5. surrealkit.toml [typegen].json_out points elsewhere -> refused!
    writeFileSync(
      path.join(root, "surrealkit.toml"),
      'folder = "database"\n\n[typegen]\njson_out = "database/types/other.json"\n',
      "utf8",
    );
    const tomlDrift = validateConfigurationDrift({ tsconfigPath });
    expect(tomlDrift.ok).toBe(false);
    expect(tomlDrift.reason).toContain("surrealkit.toml");

    // 6. loadSurqlModule fails closed by default (even without explicit tsconfig/validateDrift args)!
    const qFile = path.join(queriesDir, "list_users.surql");
    writeFileSync(qFile, "SELECT id, name FROM user;\n", "utf8");
    expect(() =>
      loadSurqlModule(qFile, {
        claretBinary: CLARET_BIN,
      }),
    ).toThrow(ConfigurationDriftError);

    // 7. Standalone directory without any tsconfig.json also fails closed by default!
    const bareDir = mkdtempSync(path.join(tmpdir(), "claret-no-tsconfig-"));
    tempDirs.push(bareDir);
    const bareQuery = path.join(bareDir, "orphan.surql");
    writeFileSync(bareQuery, "SELECT * FROM user;\n", "utf8");
    expect(() => loadSurqlModule(bareQuery)).toThrow(ConfigurationDriftError);
  });

  test("handles quoted # characters, single-quoted TOML strings, and resolves [schema.<name>] paths identically to lib/project.blood", () => {
    const root = mkdtempSync(path.join(tmpdir(), "claret-toml-quotes-"));
    tempDirs.push(root);
    const coreSchemaDir = path.join(root, "db#v1/core/schema");
    const billingSchemaDir = path.join(root, "db#v1/modules/billing/schema");
    const outsideFolderCoreDir = path.join(root, "core/schema");
    mkdirSync(coreSchemaDir, { recursive: true });
    mkdirSync(billingSchemaDir, { recursive: true });
    mkdirSync(outsideFolderCoreDir, { recursive: true });
    mkdirSync(path.join(root, "db#v1/types"), { recursive: true });

    const coreSchema = path.join(coreSchemaDir, "01_user.surql");
    const dotDotPrefixedSchema = path.join(coreSchemaDir, "..notes.surql");
    const billingSchema = path.join(billingSchemaDir, "01_invoice.surql");
    const outsideCoreSchema = path.join(outsideFolderCoreDir, "01_user.surql");
    const schemaDocPath = path.join(root, "db#v1/types/schema.json");
    writeFileSync(coreSchema, "DEFINE TABLE user SCHEMAFULL;\n", "utf8");
    writeFileSync(dotDotPrefixedSchema, "DEFINE TABLE note SCHEMAFULL;\n", "utf8");
    writeFileSync(billingSchema, "DEFINE TABLE invoice SCHEMAFULL;\n", "utf8");
    writeFileSync(outsideCoreSchema, "DEFINE TABLE user SCHEMAFULL;\n", "utf8");
    writeFileSync(
      schemaDocPath,
      JSON.stringify({ version: 2, tables: [{ name: "user" }] }),
      "utf8",
    );

    // TOML matching lib/project.blood:1092, 1110-1115:
    // - `#` inside quoted strings + single-quoted literal string
    // - `[schema.core] path = "core/schema"` -> resolves to `<root>/db#v1/core/schema` (relative to folder!)
    // - `[schema.billing]` without `path` -> resolves to `<root>/db#v1/modules/billing/schema`
    writeFileSync(
      path.join(root, "surrealkit.toml"),
      [
        'folder = "db#v1" # trailing comment',
        "[typegen]",
        "json_out = 'db#v1/types/schema.json' # single-quoted value",
        "[schema.core]",
        'path = "core/schema"',
        "[schema.billing]",
      ].join("\n"),
      "utf8",
    );

    const tsconfigPath = path.join(root, "tsconfig.json");
    const writeTsconfigSchema = (schemaRel: string) => {
      writeFileSync(
        tsconfigPath,
        JSON.stringify({
          contentMappers: [
            {
              package: "@claret/adapters",
              options: {
                schema: schemaRel,
                schemaDocument: "db#v1/types/schema.json",
              },
            },
          ],
        }),
        "utf8",
      );
    };

    // 1. `[schema.core] path = "core/schema"` matches `<root>/db#v1/core/schema/01_user.surql`
    writeTsconfigSchema("db#v1/core/schema/01_user.surql");
    const okCore = validateConfigurationDrift({ tsconfigPath });
    expect(okCore.ok).toBe(true);
    expect(okCore.schemaPath).toBe(coreSchema);
    expect(okCore.schemaDocumentPath).toBe(schemaDocPath);

    // 2. Filenames starting with `..` inside a valid schema dir (`..notes.surql`) are NOT false-flagged as traversal
    writeTsconfigSchema("db#v1/core/schema/..notes.surql");
    const okDotDotName = validateConfigurationDrift({ tsconfigPath });
    expect(okDotDotName.ok).toBe(true);
    expect(okDotDotName.schemaPath).toBe(dotDotPrefixedSchema);

    // 3. Non-default `[schema.billing]` without `path` matches `<root>/db#v1/modules/billing/schema/01_invoice.surql`
    writeTsconfigSchema("db#v1/modules/billing/schema/01_invoice.surql");
    const okBilling = validateConfigurationDrift({ tsconfigPath });
    expect(okBilling.ok).toBe(true);
    expect(okBilling.schemaPath).toBe(billingSchema);

    // 4. Pointing outside `folder` (`<root>/core/schema/01_user.surql`) MUST fail closed!
    writeTsconfigSchema("core/schema/01_user.surql");
    const drifted = validateConfigurationDrift({ tsconfigPath });
    expect(drifted.ok).toBe(false);
    expect(drifted.reason).toContain("configured schema path");
  });
});

describe("K45 Bun plugin and Node ESM loader hooks", () => {
  test("surqlBunPlugin registers real Bun.plugin onLoad hook and dynamically imports .surql", async () => {
    const { schemaFile, queriesDir } = makeTempProject();
    const queryFile = path.join(queriesDir, "get_user.surql");
    writeFileSync(
      queryFile,
      "SELECT id, name FROM user WHERE name = $name;\n",
      "utf8",
    );

    // 1. Direct plugin onLoad inspection
    const plugin = surqlBunPlugin({
      claretBinary: CLARET_BIN,
      schemaPath: schemaFile,
      checkWithClaret: true,
      validateDrift: false,
    });
    let registeredFilter: RegExp | undefined;
    let onLoadResult: { contents: string; loader: "ts" } | undefined;
    plugin.setup({
      onLoad(opts, handler) {
        registeredFilter = opts.filter;
        onLoadResult = handler({ path: queryFile });
      },
    });
    expect(registeredFilter?.test(queryFile)).toBe(true);
    expect(onLoadResult?.loader).toBe("ts");
    expect(onLoadResult?.contents).toContain("export const get_user:");

    // 2. Real runtime `Bun.plugin` dynamic import of the `.surql` file!
    Bun.plugin(plugin);
    const imported = (await import(queryFile)) as {
      readonly get_user: {
        readonly scope: string;
        readonly name: string;
        readonly sql: string;
        readonly params: readonly string[];
      };
      readonly default: unknown;
    };
    expect(imported.get_user.scope).toBe("users");
    expect(imported.get_user.name).toBe("get_user");
    expect(imported.get_user.params).toEqual(["name"]);
    expect(imported.get_user.sql).toBe(readFileSync(queryFile, "utf8"));
    expect(imported.default).toBe(imported.get_user);
  });

  test("createNodeSurqlLoader transforms file:// .surql to runnable ESM and passes through non-.surql URLs", async () => {
    const { schemaFile, queriesDir } = makeTempProject();
    const queryFile = path.join(queriesDir, "list_admins.surql");
    const sql = "SELECT id, name FROM user WHERE role = $role;\n";
    writeFileSync(queryFile, sql, "utf8");

    const loader = createNodeSurqlLoader({
      claretBinary: CLARET_BIN,
      schemaPath: schemaFile,
      checkWithClaret: true,
      validateDrift: false,
    });

    // Non-.surql URL delegates untouched to nextLoad
    let nextCalled = false;
    const passthrough = loader.load(
      "file:///tmp/app.ts",
      {},
      (url) => {
        nextCalled = true;
        return { passthroughUrl: url };
      },
    );
    expect(nextCalled).toBe(true);
    expect(passthrough).toEqual({ passthroughUrl: "file:///tmp/app.ts" });

    // `.surql` file URL returns short-circuited runnable ESM JS
    const result = loader.load(
      pathToFileURL(queryFile).href,
      {},
      () => {
        throw new Error("nextLoad should not be called for .surql");
      },
    );
    expect(result.format).toBe("module");
    expect(result.shortCircuit).toBe(true);

    // Execute the emitted JS module via data URL to prove zero residual TS syntax
    const dataUrl = `data:text/javascript;base64,${Buffer.from(result.source, "utf8").toString("base64")}`;
    const evaluated = (await import(dataUrl)) as {
      readonly list_admins: {
        readonly scope: string;
        readonly name: string;
        readonly sql: string;
        readonly params: readonly string[];
      };
      readonly default: unknown;
    };
    expect(evaluated.list_admins.scope).toBe("users");
    expect(evaluated.list_admins.name).toBe("list_admins");
    expect(evaluated.list_admins.params).toEqual(["role"]);
    expect(evaluated.list_admins.sql).toBe(sql);
    expect(evaluated.default).toBe(evaluated.list_admins);
  });
});
