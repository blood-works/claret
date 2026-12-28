# Blood scripts

Keep helper programs, verification and fixtures in `scripts/blood/<name>.blood`. They run outside `workspace.blood` so neither the `claret` library nor the `claret_cli` package depends on them.

Run any script from the repository root with `blood run`:

| Script | Purpose | Command |
| --- | --- | --- |
| `verify_offline.blood` | Verify workspace `check`/`lint`, `live_smoke.blood` check, offline `test`, and `claret` build | `blood run scripts/blood/verify_offline.blood` |
| `live_smoke.blood` | Launch a fresh disposable loopback SurrealDB `4.1.5` Docker container, run the bound CLI query and live integration tests with verdict cache off, and tear down cleanly | `blood run scripts/blood/live_smoke.blood` |

## Conventions

- Write new repository scripts in native Blood under `scripts/blood/<name>.blood` rather than shell, Python, or Node scripts.
- Use `std.sys.Process.run` with explicit argument vectors and `env` overlays (never shell string interpolation and never pass secrets on CLI flags).
- Use `defer` for deterministic teardown of containers, port forwards, and temporary files.
