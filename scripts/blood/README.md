# Blood scripts

Keep helper programs, verification and fixtures in `scripts/blood/<name>.blood`. They run outside `workspace.blood` so neither the `claret` library nor the `claret_cli` package depends on them.

Run any script from the repository root with `blood run`:

| Script | Purpose | Command |
| --- | --- | --- |
| `verify_offline.blood` | Verify `.agents/skills/` layout, agent JSON configs, reference & proto checksums, workspace `check`/`lint`, `live_smoke.blood` check, offline `test`, `claret` build, `verify_typegen.blood`, and `verify_preview.blood` safety probes | `blood run scripts/blood/verify_offline.blood` |
| `verify_typegen.blood` | Compile generated Blood models, verify zero lint findings, run runtime decode tests, and assert 5 negative compile-fail fixtures are rejected | `blood run scripts/blood/verify_typegen.blood` |
| `verify_preview.blood` | Probe `./build/claret plan` (and pre-connect `claret query` binding validation) against synthetic secret, escape-bypass, redacted-marker, and harmless-prose fixtures | `blood run scripts/blood/verify_preview.blood` |
| `gen_protocol.blood` | Regenerate (or `-- --check`) internal Blood protobuf/gRPC modules in `lib/proto/` from `proto/surrealdb/` via the standalone `scripts/blood/proto_gen/` package (`proto.gen` stays outside `workspace.blood`; run `(cd scripts/blood/proto_gen && blood pkg fetch)` once on a cold cache) | `blood run scripts/blood/gen_protocol.blood` |
| `live_smoke.blood` | Launch a fresh disposable loopback SurrealDB `4.1.5` (latest) Docker memory container (`--deny-net`), run the bound CLI query and live integration tests with verdict cache off, and tear down cleanly | `blood run scripts/blood/live_smoke.blood` |
| `live_persistent.blood` | Run a 3-container-lifetime SurrealKV (`surrealkv:///data/db`, `--deny-net`) stop/restart durability rehearsal on a labeled temporary Docker volume (`claret.persistent=1`), proving setup, baseline, seeds, active rollout, completion, terminal rollback refusal, and user rows survive real container restarts (`-- --check` validates offline) | `blood run scripts/blood/live_persistent.blood` |

## Conventions

- Write new repository scripts in native Blood under `scripts/blood/<name>.blood` rather than shell, Python, or Node scripts.
- Use `std.sys.Process.run` with explicit argument vectors and `env` overlays (never shell string interpolation and never pass secrets on CLI flags).
- Use `defer` for deterministic teardown of containers, volumes, port forwards, and temporary files.
