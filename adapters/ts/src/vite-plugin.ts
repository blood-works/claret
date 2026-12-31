import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import picomatch from "picomatch";
import type { HmrContext, Plugin, ResolvedConfig, ViteDevServer } from "vite";
import {
  loadSurqlModule,
  type LoadSurqlOptions,
  stripTypeScriptToJs,
} from "./surql-loader.ts";

/**
 * External Vite plugin wrapping the compiled `claret` binary (`K42`,
 * `docs/adapters-m5.md §4.2`).
 */

export type ClaretViteMode = "sync" | "generate";
export type ClaretViteRunMode = "serve" | "build";
export type ClaretViteLogLevel = "silent" | "error" | "info" | "debug";

export const DEFAULT_SCHEMA_GLOBS: readonly string[] = Object.freeze([
  "database/schema/**/*.surql",
  "database/modules/*/schema/**/*.surql",
]);

const KILL_GRACE_MS = 3000;
const isWindows = process.platform === "win32";

export interface ClaretViteSurqlOptions {
  readonly tsconfig?: string;
  readonly surrealkitToml?: string;
  readonly schemaPath?: string;
  readonly checkWithClaret?: boolean;
  readonly validateDrift?: boolean;
}

export interface ClaretVitePluginOptions {
  /** Execution mode: `'sync'` (default) or `'generate'`. */
  readonly mode?: ClaretViteMode;
  /** Path to the compiled `claret` binary. Default: `'claret'`. */
  readonly binary?: string;
  /** Working directory for `claret`. Defaults to Vite root. */
  readonly cwd?: string;
  /** Extra environment variables merged into child process env. */
  readonly env?: Readonly<Record<string, string>>;
  /** Subcommand in `'generate'` mode (`'compile'` default or `'typegen'`). */
  readonly generateCommand?: "compile" | "typegen";
  /** Extra CLI flags appended after `claret sync` (`mode: 'sync'` only). */
  readonly syncArgs?: readonly string[];
  /** Extra CLI flags appended after `claret compile|typegen` (`mode: 'generate'` only). */
  readonly generateArgs?: readonly string[];
  /** Schema modules to pass via `--schema`. */
  readonly schemas?: readonly string[];
  /** Database targets to pass via `--target` (`mode: 'sync'` only). */
  readonly targets?: readonly string[];
  /** Sync all modules across all targets (`mode: 'sync'` only). */
  readonly all?: boolean;
  /** Globs relative to Vite root that trigger schema runs in dev. */
  readonly schemaGlobs?: readonly string[];
  /** Directories relative to Vite root written by generation (`mode: 'generate'` only). */
  readonly generatedDirs?: readonly string[];
  /** Vite commands where the plugin runs. Default: `['serve']`. */
  readonly include?: readonly ClaretViteRunMode[];
  /** Run once at dev startup / build start. Default: `true`. */
  readonly runOnStartup?: boolean;
  /** Send `full-reload` after successful schema-triggered sync (`mode: 'sync'` only). Default: `false`. */
  readonly reloadOnSync?: boolean;
  /** Send `full-reload` after successful generation that changed files (`mode: 'generate'` only). Default: `true`. */
  readonly reloadOnGenerate?: boolean;
  /** Debounce window in milliseconds. Default: `250`. */
  readonly debounceMs?: number;
  /** Logging verbosity. Default: `'info'`. */
  readonly logLevel?: ClaretViteLogLevel;
  /** Fail Vite build on non-zero exit code. Default: `true`. */
  readonly failBuildOnError?: boolean;
  /** Enable `.surql` module loading/transform backed by `surql-loader`. Default: `false`. */
  readonly surql?: boolean | ClaretViteSurqlOptions;
}

export interface ResolvedClaretViteOptions {
  readonly mode: ClaretViteMode;
  readonly binary: string;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly generateCommand: "compile" | "typegen";
  readonly syncArgs: readonly string[];
  readonly generateArgs: readonly string[];
  readonly schemas: readonly string[];
  readonly targets: readonly string[];
  readonly all: boolean;
  readonly schemaGlobs: readonly string[];
  readonly generatedDirs: readonly string[];
  readonly include: ReadonlySet<ClaretViteRunMode>;
  readonly runOnStartup: boolean;
  readonly reloadOnSync: boolean;
  readonly reloadOnGenerate: boolean;
  readonly debounceMs: number;
  readonly logLevel: ClaretViteLogLevel;
  readonly failBuildOnError: boolean;
  readonly surql: false | ClaretViteSurqlOptions;
}

/**
 * Validates and resolves plugin options, throwing strictly on invalid
 * cross-mode option combinations (`docs/adapters-m5.md §4.2 #1`).
 */
export function resolveClaretViteOptions(
  options: ClaretVitePluginOptions = {},
): ResolvedClaretViteOptions {
  const mode = options.mode ?? "sync";
  if (mode !== "sync" && mode !== "generate") {
    throw new Error(
      `[claret-vite-plugin] unknown mode ${JSON.stringify(mode)}; expected 'sync' or 'generate'`,
    );
  }

  if (mode === "generate") {
    const forbidden = [
      options.targets !== undefined && "targets",
      options.all !== undefined && "all",
      options.syncArgs !== undefined && "syncArgs",
      options.reloadOnSync !== undefined && "reloadOnSync",
    ].filter((x): x is string => Boolean(x));
    if (forbidden.length > 0) {
      throw new Error(
        `[claret-vite-plugin] ${forbidden.join(", ")} are forbidden in mode 'generate'; generate mode never connects to a database`,
      );
    }
  } else {
    const forbidden = [
      options.generateArgs !== undefined && "generateArgs",
      options.generatedDirs !== undefined && "generatedDirs",
      options.reloadOnGenerate !== undefined && "reloadOnGenerate",
      options.generateCommand !== undefined && "generateCommand",
    ].filter((x): x is string => Boolean(x));
    if (forbidden.length > 0) {
      throw new Error(
        `[claret-vite-plugin] ${forbidden.join(", ")} only apply to mode 'generate'`,
      );
    }
  }

  const debounceMs = options.debounceMs ?? 250;
  if (!Number.isFinite(debounceMs) || debounceMs < 0) {
    throw new Error("[claret-vite-plugin] debounceMs must be a non-negative finite number");
  }

  return {
    mode,
    binary: options.binary ?? "claret",
    cwd: options.cwd,
    env: options.env,
    generateCommand: options.generateCommand ?? "compile",
    syncArgs: [...(options.syncArgs ?? [])],
    generateArgs: [...(options.generateArgs ?? [])],
    schemas: [...(options.schemas ?? [])],
    targets: [...(options.targets ?? [])],
    all: options.all ?? false,
    schemaGlobs: [...(options.schemaGlobs ?? DEFAULT_SCHEMA_GLOBS)],
    generatedDirs: [...(options.generatedDirs ?? [])],
    include: new Set<ClaretViteRunMode>(options.include ?? ["serve"]),
    runOnStartup: options.runOnStartup ?? true,
    reloadOnSync: options.reloadOnSync ?? false,
    reloadOnGenerate: options.reloadOnGenerate ?? true,
    debounceMs,
    logLevel: options.logLevel ?? "info",
    failBuildOnError: options.failBuildOnError ?? true,
    surql:
      options.surql === undefined || options.surql === false
        ? false
        : options.surql === true
          ? {}
          : { ...options.surql },
  };
}

/** Builds the exact `claret` argv for a resolved plugin run. */
export function buildClaretCommandArgs(
  options: ResolvedClaretViteOptions,
  root: string,
): string[] {
  const rootArgs = ["--root", options.cwd ?? root];
  const schemaArgs = options.schemas.flatMap((s) => ["--schema", s]);
  if (options.mode === "generate") {
    return [
      ...rootArgs,
      options.generateCommand,
      ...schemaArgs,
      ...options.generateArgs,
    ];
  }
  return [
    ...rootArgs,
    "sync",
    ...schemaArgs,
    ...options.targets.flatMap((t) => ["--target", t]),
    ...(options.all ? ["--all"] : []),
    ...options.syncArgs,
  ];
}

// ---------------------------------------------------------------------------
// Process-tree supervision & clean signal teardown
// ---------------------------------------------------------------------------

export interface StoppableProcess {
  readonly child: ChildProcess;
  readonly group: boolean;
}

export function killProcessTree(
  { child, group }: StoppableProcess,
  signal: NodeJS.Signals,
): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (isWindows) {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    return;
  }
  if (group) {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // Group already exited; fall back to direct child kill.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Already exited.
  }
}

const activeProcesses = new Set<StoppableProcess>();
const GUARD_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM"];
let guardInstalled = false;

function stopAllActive(): void {
  for (const proc of activeProcesses) {
    killProcessTree(proc, "SIGTERM");
  }
  activeProcesses.clear();
}

function onProcessSignal(signal: NodeJS.Signals): void {
  stopAllActive();
  uninstallSignalGuard();
  process.kill(process.pid, signal);
}

function installSignalGuard(): void {
  if (guardInstalled) return;
  guardInstalled = true;
  process.on("exit", stopAllActive);
  for (const sig of GUARD_SIGNALS) {
    process.on(sig, onProcessSignal);
  }
}

function uninstallSignalGuard(): void {
  if (!guardInstalled) return;
  guardInstalled = false;
  process.off("exit", stopAllActive);
  for (const sig of GUARD_SIGNALS) {
    process.off(sig, onProcessSignal);
  }
}

interface CommandResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly output: string;
}

interface RunningCommand {
  readonly child: ChildProcess;
  readonly group: boolean;
  readonly exited: Promise<void>;
  readonly result: Promise<CommandResult>;
}

function spawnClaretProcess(
  options: ResolvedClaretViteOptions,
  root: string,
  onDebugLine?: (line: string) => void,
): RunningCommand {
  // Spawn in its own POSIX process group in BOTH `sync` and `generate` modes
  // so teardown reliably terminates the child and any spawned grandchildren.
  // Never pass `shell: true` to prevent OS command injection.
  const group = !isWindows;
  const args = buildClaretCommandArgs(options, root);
  installSignalGuard();

  let child: ChildProcess;
  try {
    child = spawn(options.binary, args, {
      cwd: options.cwd ?? root,
      env: { ...process.env, ...options.env },
      stdio: ["ignore", "pipe", "pipe"],
      detached: group,
    });
  } catch (err) {
    if (activeProcesses.size === 0) uninstallSignalGuard();
    throw err;
  }

  const entry: StoppableProcess = { child, group };
  activeProcesses.add(entry);
  const release = () => {
    activeProcesses.delete(entry);
    if (activeProcesses.size === 0) uninstallSignalGuard();
  };

  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => {
      release();
      resolve();
    });
    child.once("error", () => {
      release();
      resolve();
    });
  });

  const result = new Promise<CommandResult>((resolve, reject) => {
    let output = "";
    const consume = (chunk: string) => {
      output += chunk;
      if (onDebugLine) {
        for (const line of chunk.split("\n")) {
          const trimmed = line.trimEnd();
          if (trimmed) onDebugLine(trimmed);
        }
      }
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", consume);
    child.stderr?.on("data", consume);
    child.on("error", reject);
    child.on("close", (code, signal) => {
      resolve({
        code,
        signal,
        output: output.length > 4000 ? `...${output.slice(-4000)}` : output.trim(),
      });
    });
  });

  return { child, group, exited, result };
}

async function terminateProcess(running: RunningCommand): Promise<void> {
  if (running.child.exitCode !== null || running.child.signalCode !== null) {
    return;
  }
  killProcessTree({ child: running.child, group: running.group }, "SIGTERM");
  const timer = setTimeout(() => {
    if (running.child.exitCode === null && running.child.signalCode === null) {
      killProcessTree({ child: running.child, group: running.group }, "SIGKILL");
    }
  }, KILL_GRACE_MS);
  try {
    await running.exited;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Path-segment boundary & content-hash snapshotting
// ---------------------------------------------------------------------------

function normalizePosix(p: string): string {
  return path.posix.normalize(isWindows ? p.replace(/\\/g, "/") : p);
}

/** Strict path-segment containment check (`/a/gen` does NOT match `/a/gen_extra`). */
export function isInsideDirectory(dir: string, file: string): boolean {
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function createSchemaMatcher(
  root: string,
  globs: readonly string[],
): (filePath: string) => boolean {
  const matchers = globs.map((g) => picomatch(g));
  return (filePath: string) => {
    const rel = normalizePosix(path.relative(root, filePath));
    if (rel.startsWith("..")) return false;
    return matchers.some((m) => m(rel));
  };
}

function computeWatchRoots(root: string, globs: readonly string[]): string[] {
  const dirs = new Set<string>();
  for (const glob of globs) {
    const scanned = picomatch.scan(glob);
    let dir = path.resolve(root, scanned.base);
    while (!existsSync(dir) && dir !== root && isInsideDirectory(root, dir)) {
      dir = path.dirname(dir);
    }
    if (existsSync(dir)) {
      dirs.add(dir);
    }
  }
  return [...dirs];
}

function fileStatFingerprint(filePath: string): string | undefined {
  try {
    const st = statSync(filePath, { bigint: true });
    return `${st.mtimeNs}:${st.size}`;
  } catch {
    return undefined;
  }
}

function collectFilesRecursive(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  const walk = (current: string) => {
    let entries: string[];
    try {
      entries = readdirSync(current);
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry);
      try {
        const st = statSync(full);
        if (st.isDirectory()) {
          walk(full);
        } else if (st.isFile()) {
          results.push(full);
        }
      } catch {
        // Ignore transient files during atomic replace.
      }
    }
  };
  walk(dir);
  return results.sort();
}

/** Content-hashed snapshot across `dirs` so identical rewrites never trigger spurious reloads. */
function snapshotGeneratedContent(dirs: readonly string[]): string {
  const hash = createHash("sha256");
  for (const dir of [...dirs].sort()) {
    hash.update(`dir:${dir}\0`);
    for (const file of collectFilesRecursive(dir)) {
      hash.update(`file:${file}\0`);
      try {
        hash.update(readFileSync(file));
      } catch {
        hash.update("<unreadable>");
      }
      hash.update("\0");
    }
  }
  return hash.digest("hex");
}

function sendFullReload(server: ViteDevServer): void {
  const hot = (
    server as unknown as {
      readonly hot?: { send: (payload: { type: "full-reload" }) => void };
      readonly ws?: { send: (payload: { type: "full-reload" }) => void };
    }
  ).hot;
  if (hot && typeof hot.send === "function") {
    hot.send({ type: "full-reload" });
    return;
  }
  server.ws?.send({ type: "full-reload" });
}

// ---------------------------------------------------------------------------
// Main Vite Plugin Factory (`claretVitePlugin`)
// ---------------------------------------------------------------------------

export function claretVitePlugin(
  rawOptions: ClaretVitePluginOptions = {},
): Plugin {
  // Enforce strict sync vs generate mode separation immediately upon creation.
  const options = resolveClaretViteOptions(rawOptions);
  const generating = options.mode === "generate";
  const verb = generating ? options.generateCommand : "sync";

  let config: ResolvedConfig | undefined;
  let server: ViteDevServer | undefined;
  let matchesSchemaFile: ((filePath: string) => boolean) | undefined;
  let resolvedGeneratedDirs: string[] = [];

  const heldBack = new Set<string>();
  let running = false;
  let queued = false;
  let queuedReason: string | undefined;
  let current: RunningCommand | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let disposeFn: (() => Promise<void>) | undefined;

  const log = {
    error(msg: string) {
      if (options.logLevel === "silent") return;
      (config?.logger ?? console).error(`[claret-vite-plugin] ${msg}`);
    },
    info(msg: string) {
      if (options.logLevel === "silent" || options.logLevel === "error") return;
      (config?.logger ?? console).info(`[claret-vite-plugin] ${msg}`);
    },
    debug(msg: string) {
      if (options.logLevel !== "debug") return;
      (config?.logger ?? console).info(`[claret-vite-plugin] ${msg}`);
    },
  };

  const maybeReloadAfterSuccess = (
    reason: string,
    beforeHash: string | undefined,
  ): void => {
    if (!server || reason === "startup") return;
    if (!generating) {
      if (options.reloadOnSync) {
        sendFullReload(server);
      }
      return;
    }

    const heldCount = heldBack.size;
    heldBack.clear();
    if (!options.reloadOnGenerate) return;

    const afterHash =
      resolvedGeneratedDirs.length > 0
        ? snapshotGeneratedContent(resolvedGeneratedDirs)
        : undefined;

    if (beforeHash !== undefined && afterHash === beforeHash && heldCount === 0) {
      log.debug("generated files unchanged; skipping full-reload");
      return;
    }
    sendFullReload(server);
  };

  const runOnce = async (reason: string): Promise<void> => {
    if (!config || disposed) return;
    log.info(`running \`claret ${verb}\` (${reason})`);

    const beforeHash =
      generating && resolvedGeneratedDirs.length > 0
        ? snapshotGeneratedContent(resolvedGeneratedDirs)
        : undefined;

    let result: CommandResult;
    try {
      current = spawnClaretProcess(options, config.root, (line) =>
        log.debug(line),
      );
      result = await current.result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log.error(`failed to spawn claret: ${msg}`);
      result = { code: 1, signal: null, output: msg };
    } finally {
      current = undefined;
    }

    if (disposed) return;

    if (result.code === 0) {
      log.info(
        generating
          ? "schema generation completed successfully"
          : "schema sync completed successfully",
      );
      maybeReloadAfterSuccess(reason, beforeHash);
      return;
    }

    heldBack.clear();
    const exitDesc =
      result.code === null
        ? `signal ${result.signal ?? "unknown"}`
        : `exit code ${result.code}`;
    const detail = result.output ? `\n${result.output}` : "";
    const message = `[claret-vite-plugin] claret ${verb} failed (${exitDesc})${detail}`;
    log.error(message);

    if (config.command === "build" && options.failBuildOnError) {
      throw new Error(message);
    }
  };

  const runSerialized = async (reason: string): Promise<void> => {
    if (!config || disposed) return;
    if (running) {
      queued = true;
      queuedReason = reason;
      return;
    }
    running = true;
    let nextReason = reason;
    try {
      do {
        queued = false;
        queuedReason = undefined;
        await runOnce(nextReason);
        if (queued) {
          nextReason = queuedReason ?? "queued";
        }
      } while (queued && !disposed);
    } finally {
      running = false;
      queuedReason = undefined;
    }
  };

  const scheduleRun = (reason: string): void => {
    if (disposed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void runSerialized(reason);
    }, options.debounceMs);
  };

  const buildSurqlLoadOptions = (): LoadSurqlOptions => {
    const surqlCfg = options.surql === false ? {} : options.surql;
    const root = config?.root ?? process.cwd();
    return {
      tsconfig:
        surqlCfg.tsconfig !== undefined
          ? path.resolve(root, surqlCfg.tsconfig)
          : undefined,
      surrealkitToml:
        surqlCfg.surrealkitToml !== undefined
          ? path.resolve(root, surqlCfg.surrealkitToml)
          : undefined,
      schemaPath:
        surqlCfg.schemaPath !== undefined
          ? path.resolve(root, surqlCfg.schemaPath)
          : undefined,
      claretBinary: options.binary,
      checkWithClaret: surqlCfg.checkWithClaret,
      validateDrift: surqlCfg.validateDrift,
    };
  };

  const suppressHotUpdate = (file: string): [] | undefined => {
    if (!generating || !server) return undefined;
    if (resolvedGeneratedDirs.some((dir) => isInsideDirectory(dir, file))) {
      return [];
    }
    if (running) {
      heldBack.add(file);
      return [];
    }
    return undefined;
  };

  return {
    name: "claret-vite-plugin",

    configResolved(resolved) {
      // Re-validate options at config resolution time as a defence-in-depth gate.
      resolveClaretViteOptions(rawOptions);
      config = resolved;
      matchesSchemaFile = createSchemaMatcher(resolved.root, options.schemaGlobs);
      resolvedGeneratedDirs = options.generatedDirs.map((dir) =>
        path.resolve(resolved.root, dir),
      );
    },

    async buildStart() {
      if (
        !config ||
        !options.include.has("build") ||
        config.command !== "build"
      ) {
        return;
      }
      if (options.runOnStartup) {
        await runSerialized("build-start");
      }
    },

    async configureServer(devServer) {
      if (!options.include.has("serve")) {
        return;
      }
      server = devServer;
      disposed = false;

      const root = devServer.config.root;
      if (!config) {
        config = devServer.config;
        matchesSchemaFile = createSchemaMatcher(root, options.schemaGlobs);
        resolvedGeneratedDirs = options.generatedDirs.map((dir) =>
          path.resolve(root, dir),
        );
      }

      const watchDirs = computeWatchRoots(root, options.schemaGlobs);
      const knownFingerprints = new Map<string, string>();
      for (const dir of watchDirs) {
        for (const file of collectFilesRecursive(dir)) {
          if (matchesSchemaFile?.(file)) {
            const fp = fileStatFingerprint(file);
            if (fp) knownFingerprints.set(file, fp);
          }
        }
        devServer.watcher.add(dir);
      }

      const handleEvent =
        (event: "add" | "change" | "unlink") => (filePath: string) => {
          if (!matchesSchemaFile?.(filePath)) return;
          if (event === "unlink") {
            knownFingerprints.delete(filePath);
          } else {
            const fp = fileStatFingerprint(filePath);
            if (fp !== undefined) {
              if (knownFingerprints.get(filePath) === fp) return;
              knownFingerprints.set(filePath, fp);
            }
          }
          scheduleRun(event);
        };

      const onAdd = handleEvent("add");
      const onChange = handleEvent("change");
      const onUnlink = handleEvent("unlink");

      devServer.watcher.on("add", onAdd);
      devServer.watcher.on("change", onChange);
      devServer.watcher.on("unlink", onUnlink);

      disposeFn = async () => {
        if (disposed) return;
        disposed = true;
        devServer.watcher.off("add", onAdd);
        devServer.watcher.off("change", onChange);
        devServer.watcher.off("unlink", onUnlink);
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        if (current) {
          await terminateProcess(current);
        }
      };

      devServer.httpServer?.once("close", () => {
        void disposeFn?.();
      });

      if (!options.runOnStartup) return;
      if (generating) {
        await runSerialized("startup");
      } else {
        scheduleRun("startup");
      }
    },

    handleHotUpdate(ctx: HmrContext) {
      return suppressHotUpdate(ctx.file);
    },

    hotUpdate({ file }) {
      return suppressHotUpdate(file);
    },

    load(id: string) {
      if (options.surql === false || id.startsWith("\0")) return null;
      const file = id.split("?", 1)[0] ?? id;
      if (!file.endsWith(".surql")) return null;
      const tsSource = loadSurqlModule(file, buildSurqlLoadOptions());
      return {
        code: stripTypeScriptToJs(tsSource),
        map: null,
      };
    },

    transform(code: string, id: string) {
      if (options.surql === false || id.startsWith("\0")) return null;
      const file = id.split("?", 1)[0] ?? id;
      if (!file.endsWith(".surql")) return null;
      // Already transformed by `load()` hook.
      if (code.includes("Object.freeze({") && code.includes("export default")) {
        return null;
      }
      const tsSource = loadSurqlModule(file, buildSurqlLoadOptions());
      return {
        code: stripTypeScriptToJs(tsSource),
        map: null,
      };
    },

    async closeBundle() {
      await disposeFn?.();
    },
  };
}

export default claretVitePlugin;
