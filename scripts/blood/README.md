# Blood scripts

Keep helper programs, verification and fixtures in `scripts/blood/<name>.blood`. They run outside `workspace.blood` so neither the `claret` library nor the `claret_cli` package depends on them.

Run any script from the repository root with `blood run`:

| Script | Purpose | Command |
| --- | --- | --- |
| `verify_offline.blood` | Verify `.proto` checksums, workspace `check`/`lint`, `live_smoke.blood`/`live_persistent.blood`/`bench_claret.blood`/`compare_differential.blood` `-- --check` offline probes, offline `test`, `claret` build, `verify_typegen.blood`, `verify_preview.blood` safety probes, and `--help` | `blood run scripts/blood/verify_offline.blood` |
| `verify_typegen.blood` | Compile generated Blood models, verify zero lint findings, run runtime decode tests, and assert 5 negative compile-fail fixtures are rejected | `blood run scripts/blood/verify_typegen.blood` |
| `verify_preview.blood` | Probe `./build/claret plan` (and pre-connect `claret query` binding validation) against synthetic secret, escape-bypass, redacted-marker, and harmless-prose fixtures | `blood run scripts/blood/verify_preview.blood` |
| `gen_protocol.blood` | Regenerate (or `-- --check`) internal Blood protobuf/gRPC modules in `lib/proto/` from `proto/surrealdb/` via the standalone `scripts/blood/proto_gen/` package (`proto.gen` stays outside `workspace.blood`; run `(cd scripts/blood/proto_gen && blood pkg fetch)` once on a cold cache) | `blood run scripts/blood/gen_protocol.blood` |
| `live_smoke.blood` | Launch a fresh disposable loopback SurrealDB `4.1.5` (latest) Docker memory container (`--deny-net`), run the bound CLI query and live integration tests with verdict cache off, and tear down cleanly (`-- --check` validates offline) | `blood run scripts/blood/live_smoke.blood` |
| `live_persistent.blood` | Run a 3-container-lifetime SurrealKV (`surrealkv:///data/db`, `--deny-net`) stop/restart durability rehearsal on a labeled temporary Docker volume (`claret.persistent=1`), proving setup, baseline, seeds, active rollout, completion, terminal rollback refusal, and user rows survive real container restarts (`-- --check` validates offline) | `blood run scripts/blood/live_persistent.blood` |
| `bench_claret.blood` | Compile a native release `arm64` Blood benchmark harness in an isolated temp workspace outside timed windows and measure 36 Claret scenarios (query construction, lossless codec throughput, live SurrealDB `4.1.5` gRPC latency, and 10/50/100-table rollout scale); supports `-- --check` (offline self-checks), `-- --offline` (Docker-free), `-- --with-surqlize` (runs `references/surqlize/benchmarks/bench.ts` in a disposable `TempDir` copy), and `-- --json <path>` | `blood run scripts/blood/bench_claret.blood` |
| `compare_differential.blood` | Run 14 live side-by-side differential scenarios (`D01–D14`) on separate fresh databases (`dev_claret_smoke_*` vs `dev_claret_ref_*`) against a disposable loopback SurrealDB `4.1.5` `--deny-net` container and a disposable `TempDir` copy of `references/surqlize`; supports `-- --check` (offline normalizer/comparator self-checks), `-- --offline`, `-- --with-ref-suites` (runs upstream Surqlize unit/integration suites and probes SurrealKit availability), and `-- --json <path>` | `blood run scripts/blood/compare_differential.blood` |

## Conventions

- Write new repository scripts in native Blood under `scripts/blood/<name>.blood` rather than shell, Python, or Node scripts.
- Use `std.sys.Process.run` with explicit argument vectors and `env` overlays (never shell string interpolation and never pass secrets on CLI flags).
- Use `defer` for deterministic teardown of containers, volumes, port forwards, and temporary files.
