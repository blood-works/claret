import { afterEach, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HmrContext, Plugin, ResolvedConfig, ViteDevServer } from "vite";
import { loadSurqlModule, stripTypeScriptToJs } from "../src/surql-loader.ts";
import {
  buildClaretCommandArgs,
  claretVitePlugin,
  isInsideDirectory,
  resolveClaretViteOptions,
} from "../src/vite-plugin.ts";

const CLARET_BIN = path.resolve(import.meta.dir, "../../../build/claret");
const tempDirs: string[] = [];

function makeTempProject(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "claret-vite-test-"));
  tempDirs.push(dir);
  mkdirSync(path.join(dir, "database/schema"), { recursive: true });
  writeFileSync(
    path.join(dir, "database/schema/01_user.surql"),
    "DEFINE TABLE user SCHEMAFULL;\nDEFINE FIELD name ON TABLE user TYPE string;\n",
    "utf8",
  );
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeFakeResolvedConfig(
  root: string,
  command: "serve" | "build" = "serve",
): ResolvedConfig {
  return {
    root,
    command,
    logger: {
      info: () => {},
      warn: () => {},
      warnOnce: () => {},
      error: () => {},
      clearScreen: () => {},
      hasErrorLogged: () => false,
      hasWarned: false,
    },
  } as unknown as ResolvedConfig;
}

function makeFakeDevServer(root: string): {
  server: ViteDevServer;
  watcher: EventEmitter & { added: string[]; add: (p: string) => void };
  reloads: Array<{ type: string }>;
  httpServer: EventEmitter;
} {
  const watcher = Object.assign(new EventEmitter(), {
    added: [] as string[],
    add(p: string) {
      this.added.push(p);
    },
  });
  const reloads: Array<{ type: string }> = [];
  const httpServer = new EventEmitter();
  const config = makeFakeResolvedConfig(root, "serve");

  const server = {
    config,
    watcher,
    httpServer,
    ws: {
      send(payload: { type: string }) {
        reloads.push(payload);
      },
    },
    hot: {
      send(payload: { type: string }) {
        reloads.push(payload);
      },
    },
  } as unknown as ViteDevServer;

  return { server, watcher, reloads, httpServer };
}

function callHook(
  hook: unknown,
  ...args: unknown[]
): unknown {
  if (!hook) {
    throw new Error("expected Vite plugin hook to be defined");
  }
  const fn =
    typeof hook === "function"
      ? (hook as (...a: unknown[]) => unknown)
      : (hook as { handler: (...a: unknown[]) => unknown }).handler;
  return fn(...args);
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 5000,
  intervalMs = 10,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await wait(intervalMs);
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`);
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

describe("K42 claretVitePlugin strict option separation & helpers", () => {
  test("throws at config resolution on invalid sync vs generate option combinations", () => {
    // Generate mode forbids all database flags
    expect(() =>
      claretVitePlugin({ mode: "generate", targets: ["prod"] }),
    ).toThrow(/targets.*forbidden in mode 'generate'/);
    expect(() => claretVitePlugin({ mode: "generate", all: true })).toThrow(
      /all.*forbidden in mode 'generate'/,
    );
    expect(() =>
      claretVitePlugin({ mode: "generate", syncArgs: ["--dry-run"] }),
    ).toThrow(/syncArgs.*forbidden in mode 'generate'/);
    expect(() =>
      claretVitePlugin({ mode: "generate", reloadOnSync: true }),
    ).toThrow(/reloadOnSync.*forbidden in mode 'generate'/);

    // Sync mode (explicit and default) forbids generation flags
    expect(() =>
      claretVitePlugin({ mode: "sync", generateArgs: ["--compact"] }),
    ).toThrow(/generateArgs.*only apply to mode 'generate'/);
    expect(() =>
      claretVitePlugin({ generatedDirs: ["database/types"] }),
    ).toThrow(/generatedDirs.*only apply to mode 'generate'/);
    expect(() =>
      claretVitePlugin({ mode: "sync", reloadOnGenerate: true }),
    ).toThrow(/reloadOnGenerate.*only apply to mode 'generate'/);

    // Unknown mode throws
    expect(() =>
      claretVitePlugin({ mode: "bogus" as "sync" }),
    ).toThrow(/unknown mode/);
  });

  test("builds distinct CLI argv for sync vs generate and enforces strict path-segment boundaries", () => {
    const syncOpts = resolveClaretViteOptions({
      mode: "sync",
      schemas: ["billing"],
      targets: ["local"],
      syncArgs: ["--dry-run"],
    });
    expect(buildClaretCommandArgs(syncOpts, "/proj")).toEqual([
      "--root",
      "/proj",
      "sync",
      "--schema",
      "billing",
      "--target",
      "local",
      "--dry-run",
    ]);

    const genOpts = resolveClaretViteOptions({
      mode: "generate",
      schemas: ["billing"],
      generateArgs: ["--compact"],
    });
    expect(buildClaretCommandArgs(genOpts, "/proj")).toEqual([
      "--root",
      "/proj",
      "compile",
      "--schema",
      "billing",
      "--compact",
    ]);

    // Strict segment boundary: /proj/generated does NOT match /proj/generated_extra
    expect(isInsideDirectory("/proj/generated", "/proj/generated/types.ts")).toBe(
      true,
    );
    expect(
      isInsideDirectory("/proj/generated", "/proj/generated_extra/types.ts"),
    ).toBe(false);
  });
});

describe("K42 claretVitePlugin real Claret binary integration & HMR", () => {
  test("runs real compiled claret binary in generate mode, suppresses generatedDirs HMR, and reloads only on actual change", async () => {
    expect(existsSync(CLARET_BIN)).toBe(true);
    const root = makeTempProject();
    const { server, watcher, reloads } = makeFakeDevServer(root);

    const plugin: Plugin = claretVitePlugin({
      mode: "generate",
      binary: CLARET_BIN,
      generatedDirs: ["database/types"],
      debounceMs: 25,
      logLevel: "silent",
    });

    callHook(plugin.configResolved, server.config);
    await callHook(plugin.configureServer, server);

    // Startup compilation produced real Schema Document v2 on disk, with ZERO startup reloads
    const schemaJsonPath = path.join(root, "database/types/schema.json");
    expect(existsSync(schemaJsonPath)).toBe(true);
    const doc1 = JSON.parse(readFileSync(schemaJsonPath, "utf8")) as {
      version: number;
      tables: Array<{ name: string; fields: Array<{ path: string[] }> }>;
    };
    expect(doc1.version).toBe(2);
    expect(doc1.tables[0]?.name).toBe("user");
    expect(reloads).toHaveLength(0);

    // handleHotUpdate suppresses files inside generatedDirs, NOT sibling dirs
    const suppressed = callHook(plugin.handleHotUpdate, {
      file: schemaJsonPath,
    } as HmrContext);
    expect(suppressed).toEqual([]);

    const sibling = callHook(plugin.handleHotUpdate, {
      file: path.join(root, "database/types_extra/app.ts"),
    } as HmrContext);
    expect(sibling).toBeUndefined();

    // Edit schema file -> adds email field -> single full-reload emitted!
    const schemaFile = path.join(root, "database/schema/01_user.surql");
    writeFileSync(
      schemaFile,
      "DEFINE TABLE user SCHEMAFULL;\nDEFINE FIELD name ON TABLE user TYPE string;\nDEFINE FIELD email ON TABLE user TYPE option<string>;\n",
      "utf8",
    );
    const futureTime = new Date(Date.now() + 2000);
    utimesSync(schemaFile, futureTime, futureTime);
    watcher.emit("change", schemaFile);

    await waitUntil(() => reloads.length === 1);
    const doc2 = JSON.parse(readFileSync(schemaJsonPath, "utf8")) as {
      tables: Array<{ fields: Array<{ path: string[] }> }>;
    };
    expect(doc2.tables[0]?.fields).toHaveLength(2);
    expect(reloads).toEqual([{ type: "full-reload" }]);

    // Touch schema file with IDENTICAL content -> recompiles identical schema.json -> ZERO new reloads!
    const schemaJsonMtimeBefore = readFileSync(schemaJsonPath, "utf8");
    const futureTime2 = new Date(Date.now() + 5000);
    utimesSync(schemaFile, futureTime2, futureTime2);
    watcher.emit("change", schemaFile);

    await wait(120);
    expect(readFileSync(schemaJsonPath, "utf8")).toBe(schemaJsonMtimeBefore);
    expect(reloads).toHaveLength(1);

    await callHook(plugin.closeBundle);
  });

  test("enforces default include: ['serve'] and opt-in build mode with failBuildOnError", async () => {
    const root = makeTempProject();

    // Default include: ['serve'] does NOT run on buildStart
    const defaultPlugin = claretVitePlugin({
      mode: "generate",
      binary: CLARET_BIN,
      logLevel: "silent",
    });
    callHook(defaultPlugin.configResolved, makeFakeResolvedConfig(root, "build"));
    await callHook(defaultPlugin.buildStart);
    expect(existsSync(path.join(root, "database/types/schema.json"))).toBe(false);

    // Opt-in include: ['serve', 'build'] DOES run on buildStart
    const buildPlugin = claretVitePlugin({
      mode: "generate",
      binary: CLARET_BIN,
      include: ["serve", "build"],
      logLevel: "silent",
    });
    callHook(buildPlugin.configResolved, makeFakeResolvedConfig(root, "build"));
    await callHook(buildPlugin.buildStart);
    expect(existsSync(path.join(root, "database/types/schema.json"))).toBe(true);

    // Corrupt schema fails build when failBuildOnError is true (default)
    writeFileSync(
      path.join(root, "database/schema/01_user.surql"),
      "THIS IS NOT VALID SURREALQL ;;;",
      "utf8",
    );
    await expect(callHook(buildPlugin.buildStart)).rejects.toThrow(
      /claret compile failed/,
    );

    // failBuildOnError: false logs without throwing
    const lenientBuildPlugin = claretVitePlugin({
      mode: "generate",
      binary: CLARET_BIN,
      include: ["build"],
      failBuildOnError: false,
      logLevel: "silent",
    });
    callHook(
      lenientBuildPlugin.configResolved,
      makeFakeResolvedConfig(root, "build"),
    );
    await expect(
      callHook(lenientBuildPlugin.buildStart),
    ).resolves.toBeUndefined();
  });

  test("deterministically serializes concurrent runs, coalesces queued edits to exactly 2 runs, and terminates child + grandchild process groups in both modes", async () => {
    const root = makeTempProject();
    const logFile = path.join(root, "runs.log");
    const lockFile = path.join(root, "active.lock");
    const counterFile = path.join(root, "count.txt");
    const runnerScript = path.join(root, "fake-claret.sh");

    // Deterministic barrier-synchronized runner:
    // Run 1 creates `started.1` and blocks until `release.1` exists.
    // Run 2 creates `started.2` and exits immediately after creating `done.2`.
    writeFileSync(
      runnerScript,
      `#!/bin/sh
if [ -f "${lockFile}" ]; then
  echo "CONCURRENT_OVERLAP" >> "${logFile}"
  exit 2
fi
touch "${lockFile}"
N=1
if [ -f "${counterFile}" ]; then
  N=$(( $(cat "${counterFile}") + 1 ))
fi
echo "$N" > "${counterFile}"
echo "START:$N" >> "${logFile}"
touch "${root}/started.$N"
if [ "$N" = "1" ]; then
  while [ ! -f "${root}/release.1" ]; do
    sleep 0.01
  done
fi
rm -f "${lockFile}"
echo "END:$N" >> "${logFile}"
touch "${root}/done.$N"
`,
      { mode: 0o755 },
    );

    const { server, watcher } = makeFakeDevServer(root);
    const plugin = claretVitePlugin({
      mode: "generate",
      binary: runnerScript,
      runOnStartup: false,
      debounceMs: 15,
      logLevel: "silent",
    });

    callHook(plugin.configResolved, server.config);
    await callHook(plugin.configureServer, server);

    const schemaFile = path.join(root, "database/schema/01_user.surql");
    let t = Date.now() + 1000;
    const triggerEdit = () => {
      t += 1000;
      utimesSync(schemaFile, new Date(t), new Date(t));
      watcher.emit("change", schemaFile);
    };

    // 1. Trigger initial run and wait deterministically for Run 1 to enter barrier
    triggerEdit();
    await waitUntil(() => existsSync(path.join(root, "started.1")));

    // 2. Fire 3 rapid edits while Run 1 is blocked (wait past debounce after last edit)
    triggerEdit();
    triggerEdit();
    triggerEdit();
    await wait(40);

    // 3. Release Run 1 and wait deterministically for single coalesced Run 2 to finish
    writeFileSync(path.join(root, "release.1"), "go", "utf8");
    await waitUntil(() => existsSync(path.join(root, "done.2")));
    await wait(40);

    const logLines = readFileSync(logFile, "utf8").trim().split("\n");
    expect(logLines).not.toContain("CONCURRENT_OVERLAP");
    const starts = logLines.filter((l) => l.startsWith("START:")).length;
    expect(starts).toBe(2);
    await callHook(plugin.closeBundle);

    // 4. Verify process-group teardown kills BOTH child AND spawned grandchild in BOTH generate and sync modes!
    for (const mode of ["generate", "sync"] as const) {
      const pgRoot = makeTempProject();
      const childPidFile = path.join(pgRoot, "child.pid");
      const grandchildPidFile = path.join(pgRoot, "grandchild.pid");
      const hangScript = path.join(pgRoot, "hang-with-grandchild.sh");
      writeFileSync(
        hangScript,
        `#!/bin/sh
echo $$ > "${childPidFile}"
sleep 30 &
echo $! > "${grandchildPidFile}"
wait
`,
        { mode: 0o755 },
      );

      const env = makeFakeDevServer(pgRoot);
      const pgPlugin = claretVitePlugin({
        mode,
        binary: hangScript,
        runOnStartup: false,
        debounceMs: 10,
        logLevel: "silent",
      });
      callHook(pgPlugin.configResolved, env.server.config);
      await callHook(pgPlugin.configureServer, env.server);

      const sf = path.join(pgRoot, "database/schema/01_user.surql");
      const mt = new Date(Date.now() + 2000);
      utimesSync(sf, mt, mt);
      env.watcher.emit("change", sf);

      await waitUntil(
        () => existsSync(childPidFile) && existsSync(grandchildPidFile),
      );
      const childPid = Number(readFileSync(childPidFile, "utf8").trim());
      const grandchildPid = Number(
        readFileSync(grandchildPidFile, "utf8").trim(),
      );
      expect(isPidAlive(childPid)).toBe(true);
      expect(isPidAlive(grandchildPid)).toBe(true);

      await callHook(pgPlugin.closeBundle);
      await waitUntil(() => !isPidAlive(childPid) && !isPidAlive(grandchildPid));
      expect(isPidAlive(childPid)).toBe(false);
      expect(isPidAlive(grandchildPid)).toBe(false);
    }
  });

  test("supports .surql load and transform hooks agreeing with surql-loader", () => {
    const root = makeTempProject();
    mkdirSync(path.join(root, "queries/users"), { recursive: true });
    const schemaFile = path.join(root, "database/schema/01_user.surql");
    const queryFile = path.join(root, "queries/users/find_by_name.surql");
    writeFileSync(
      queryFile,
      "SELECT id, name FROM user WHERE name = $name;\n",
      "utf8",
    );

    const plugin = claretVitePlugin({
      mode: "generate",
      binary: CLARET_BIN,
      surql: {
        schemaPath: schemaFile,
        checkWithClaret: true,
        validateDrift: false,
      },
      logLevel: "silent",
    });

    callHook(plugin.configResolved, makeFakeResolvedConfig(root, "serve"));

    const loaded = callHook(plugin.load, queryFile) as {
      code: string;
      map: null;
    } | null;
    expect(loaded).not.toBeNull();

    const expectedJs = stripTypeScriptToJs(
      loadSurqlModule(queryFile, {
        claretBinary: CLARET_BIN,
        schemaPath: schemaFile,
        checkWithClaret: true,
        validateDrift: false,
      }),
    );
    expect(loaded!.code).toBe(expectedJs);

    // Calling transform on already-loaded JS is a no-op (returns null),
    // while calling transform on raw .surql transforms identically.
    expect(callHook(plugin.transform, loaded!.code, queryFile)).toBeNull();
    const transformed = callHook(
      plugin.transform,
      readFileSync(queryFile, "utf8"),
      queryFile,
    ) as { code: string; map: null } | null;
    expect(transformed?.code).toBe(expectedJs);
  });
});
