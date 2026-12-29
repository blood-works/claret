# Blood scripts

Keep helper programs, verification and fixtures in `scripts/blood/<name>.blood`. They run outside `workspace.blood` so neither the `claret` library nor the `claret_cli` package depends on them.

Run any script from the repository root with `blood run`:

| Script | Purpose | Command |
| --- | --- | --- |
| `verify_offline.blood` | Verify `.proto` checksums, workspace `check`/`lint`, `live_smoke.blood` check, offline `test`, `claret` build, and `verify_preview.blood` safety probes | `blood run scripts/blood/verify_offline.blood` |
| `verify_preview.blood` | Probe `./build/claret plan` (and pre-connect `claret query` binding validation) against synthetic secret, escape-bypass, redacted-marker, and harmless-prose fixtures | `blood run scripts/blood/verify_preview.blood` |
| `gen_protocol.blood` | Regenerate (or `-- --check`) internal Blood protobuf/gRPC modules in `lib/proto/` from `proto/surrealdb/` via the standalone `scripts/blood/proto_gen/` package (`proto.gen` stays outside `workspace.blood`; run `(cd scripts/blood/proto_gen && blood pkg fetch)` once on a cold cache) | `blood run scripts/blood/gen_protocol.blood` |
| `live_smoke.blood` | Launch a fresh disposable loopback SurrealDB `4.1.5` Docker container, run the bound CLI query and live integration tests with verdict cache off, and tear down cleanly | `blood run scripts/blood/live_smoke.blood` |

## Conventions

- Write new repository scripts in native Blood under `scripts/blood/<name>.blood` rather than shell, Python, or Node scripts.
- Use `std.sys.Process.run` with explicit argument vectors and `env` overlays (never shell string interpolation and never pass secrets on CLI flags).
- Use `defer` for deterministic teardown of containers, port forwards, and temporary files.
