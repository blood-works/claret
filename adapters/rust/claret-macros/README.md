# `claret-macros` — Zero-Dependency Rust Proc-Macros for Claret (`K41`)

Compile-time `.surql` embedding macros (`embed_schema!`, `embed_seed!`) for Rust hosts pairing with Claret's native tracking-key contract (`lib/families.blood::normalize_embedded_tracking_key`, `docs/adapters-m5.md` §3).

## Zero External Dependencies

Both `claret-macros` and its backing core crate `claret-embed-core` depend strictly on Rust `std` and built-in `proc_macro` — no `syn`, `quote`, `proc-macro2`, or `walkdir`. This guarantees fast, deterministic, 100% offline compilation.

## Usage

```rust
use claret_embed_core::EmbeddedSqlFile;
use claret_macros::{embed_schema, embed_seed};

// Default folder ("database"):
//   "database/schema/01_users.surql" -> key "schema/01_users.surql"
static SCHEMA: &[EmbeddedSqlFile] = embed_schema!("database/schema");
static SEEDS: &[EmbeddedSqlFile] = embed_seed!("database/seed");

// Explicit project folder override:
//   "ops/db/modules/billing/schema/01_invoice.surql" -> key "modules/billing/schema/01_invoice.surql"
static BILLING_SCHEMA: &[EmbeddedSqlFile] = embed_schema!(
    "ops/db/modules/billing/schema",
    folder = "ops/db",
);
static BILLING_SEEDS: &[EmbeddedSqlFile] = embed_seed!(
    "ops/db/modules/billing/seed",
    folder = "ops/db",
);

// Zero-argument defaults ("database/schema" and "database/seed", folder = "database"):
// static DEFAULT_SCHEMA: &[EmbeddedSqlFile] = embed_schema!();
// static DEFAULT_SEEDS: &[EmbeddedSqlFile] = embed_seed!();
```

Each macro expands to a `&'static [EmbeddedSqlFile]` slice whose entries are sorted deterministically in lexical tracking-key order and whose `sql` field uses `::core::include_str!(...)` so Cargo tracks edits to embedded `.surql` files automatically.

> [!NOTE]
> Just like SurrealKit's `surrealkit-macros`, `include_str!` tracks edits to existing `.surql` files, while adding or removing files requires `println!("cargo:rerun-if-changed=database");` in your crate's `build.rs`.

## Tracking-Key Parity (`docs/adapters-m5.md` §3.1)

`claret_embed_core::normalize_embedded_tracking_key(raw_path, folder)` matches `lib/families.blood::normalize_embedded_tracking_key` byte-for-byte:

| Input `raw_path` | `folder` | Normalized tracking key |
| --- | --- | --- |
| `./database/schema/a.surql` | `database` | `schema/a.surql` |
| `database/seed/01_init.surql` | `database` | `seed/01_init.surql` |
| `./database/modules/billing/schema/a.surql` | `database` | `modules/billing/schema/a.surql` |
| `./database/modules/billing/seed/01_init.surql` | `database` | `modules/billing/seed/01_init.surql` |
| `schema/a.surql` | `database` | `schema/a.surql` |
| `database/database/schema/a.surql` | `database` | `database/schema/a.surql` |
| `../escape.surql`, `/abs/a.surql`, `a\b.surql`, `database/`, `""`, `database//a.surql`, `.`, `database/.`, `C:a.surql`, control chars | any | Rejected (`Err(TrackingKeyError)`) |

## Compile-Time Security Guarantees

- Paths are resolved strictly relative to `CARGO_MANIFEST_DIR`.
- Absolute paths, Windows drive/UNC prefixes, backslashes, `..` traversal, empty segments (`//`), trailing slashes, trailing `/.`, control characters (ASCII and Unicode C1), and invalid `folder` arguments fail compilation immediately via `compile_error!`.
- Every directory and symlink encountered during traversal is canonicalized and verified to stay within `CARGO_MANIFEST_DIR`; escaping symlinks, broken symlinks, and symlink cycles fail compilation via `compile_error!`.
- Only regular `.surql` files (or in-root symlinks resolving to `.surql` files) are embedded; non-`.surql` files are ignored.

## Testing

From the workspace root `adapters/rust/`:

```sh
cargo test
```
