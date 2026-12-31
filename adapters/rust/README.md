# Claret External Rust Proc-Macro Adapter (`K41`)

Zero-dependency Rust workspace implementing Claret's external compile-time `.surql` embedding contract (`docs/adapters-m5.md` §3):

| Crate | Type | Exports |
| --- | --- | --- |
| [`claret-embed-core`](claret-embed-core/) | Pure Rust library (`std` only) | `EmbeddedSqlFile`, `EmbeddedEntry`, `TrackingKeyError`, `EmbedError`, `normalize_embedded_tracking_key`, `validate_relative_path`, `collect_surql_files` |
| [`claret-macros`](claret-macros/) | Proc-macro crate (`proc_macro` + `claret-embed-core`) | `embed_schema!`, `embed_seed!` |

## Workspace Boundary

This Cargo workspace lives strictly under `adapters/rust/`, completely outside `workspace.blood`. Zero Cargo or Rust dependencies enter the native Blood library (`lib/`) or CLI (`cli/`). Both crates use **zero external crates** (Rust `std` and built-in `proc_macro` only) so builds and tests run 100% offline.

## Verification

Run offline against a read-only mount with an isolated target directory:

```sh
docker run --rm --network=none \
  -e CARGO_TARGET_DIR=/tmp/target \
  -v "$PWD/adapters/rust:/src:ro" \
  -w /src \
  rust:1.100-slim-bookworm \
  cargo test
```

See [`claret-macros/README.md`](claret-macros/README.md) for macro usage, tracking-key parity rules, and security guarantees.
