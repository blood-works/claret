use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use claret_embed_core::{
    collect_surql_files, normalize_embedded_tracking_key, EmbedError, EmbeddedSqlFile,
    TrackingKeyError, DEFAULT_FOLDER,
};
use claret_macros::{embed_schema, embed_seed};

const SCHEMA_CONST: &[EmbeddedSqlFile] = embed_schema!(
    "tests/fixtures/database/schema",
    folder = "tests/fixtures/database"
);

static SCHEMA_LEADING_DOT: &[EmbeddedSqlFile] = embed_schema!(
    "./tests/fixtures/database/schema",
    folder = "./tests/fixtures/database",
);

static SCHEMA_RAW_LITS: &[EmbeddedSqlFile] = embed_schema!(
    r#"tests/fixtures/database/schema"#,
    folder = r"tests/fixtures/database"
);

static SCHEMA_NO_WHITESPACE: &[EmbeddedSqlFile] =
    embed_schema!("tests/fixtures/database/schema",folder="tests/fixtures/database");

static SCHEMA_DEFAULT_FOLDER: &[EmbeddedSqlFile] = embed_schema!("tests/fixtures/database/schema");

static BILLING_SCHEMA: &[EmbeddedSqlFile] = embed_schema!(
    "tests/fixtures/database/modules/billing/schema",
    folder = "tests/fixtures/database"
);

static SEEDS_STATIC: &[EmbeddedSqlFile] = embed_seed!(
    "tests/fixtures/database/seed",
    folder = "tests/fixtures/database"
);

static BILLING_SEEDS: &[EmbeddedSqlFile] = embed_seed!(
    "tests/fixtures/database/modules/billing/seed",
    folder = "tests/fixtures/database"
);

macro_rules! forward_embed_schema {
    ($dir:literal, $folder:literal) => {
        embed_schema!($dir, folder = $folder)
    };
}

static SCHEMA_VIA_MACRO_RULES: &[EmbeddedSqlFile] = forward_embed_schema!(
    "tests/fixtures/database/schema",
    "tests/fixtures/database"
);

static EMPTY_SCHEMA: &[EmbeddedSqlFile] = embed_schema!(
    "tests/fixtures/database/empty_schema",
    folder = "tests/fixtures/database"
);

#[test]
fn embed_schema_expands_deterministic_keys_and_sql() {
    assert_eq!(SCHEMA_CONST.len(), 3);
    assert_eq!(
        SCHEMA_CONST.iter().map(|f| f.key).collect::<Vec<_>>(),
        vec![
            "schema/01_users.surql",
            "schema/02_posts.surql",
            "schema/nested/03_indexes.surql",
        ]
    );
    assert_eq!(
        SCHEMA_CONST[0].sql,
        "DEFINE TABLE user SCHEMAFULL;\nDEFINE FIELD email ON TABLE user TYPE string;\n"
    );
    assert_eq!(
        SCHEMA_CONST[1].sql,
        "DEFINE TABLE post SCHEMAFULL;\nDEFINE FIELD author ON TABLE post TYPE record<user>;\nDEFINE FIELD title ON TABLE post TYPE string;\n"
    );
    assert_eq!(
        SCHEMA_CONST[2].sql,
        "DEFINE INDEX idx_user_email ON TABLE user FIELDS email UNIQUE;\n"
    );

    // Leading `./`, raw string literals, and macro_rules! Delimiter::None forwarding
    // all produce byte-identical output.
    assert_eq!(SCHEMA_LEADING_DOT, SCHEMA_CONST);
    assert_eq!(SCHEMA_RAW_LITS, SCHEMA_CONST);
    assert_eq!(SCHEMA_NO_WHITESPACE, SCHEMA_CONST);
    assert_eq!(SCHEMA_VIA_MACRO_RULES, SCHEMA_CONST);

    // Default folder ("database") does not strip non-matching prefix "tests/...".
    assert_eq!(
        SCHEMA_DEFAULT_FOLDER.iter().map(|f| f.key).collect::<Vec<_>>(),
        vec![
            "tests/fixtures/database/schema/01_users.surql",
            "tests/fixtures/database/schema/02_posts.surql",
            "tests/fixtures/database/schema/nested/03_indexes.surql",
        ]
    );

    // Empty .surql directory expands cleanly without type ambiguity.
    assert!(EMPTY_SCHEMA.is_empty());
    let local_empty = embed_schema!(
        "tests/fixtures/database/empty_schema",
        folder = "tests/fixtures/database"
    );
    assert!(local_empty.is_empty());
}

#[test]
fn embed_schema_and_seed_modules_match_claret_tracking_keys() {
    assert_eq!(
        BILLING_SCHEMA.iter().map(|f| f.key).collect::<Vec<_>>(),
        vec![
            "modules/billing/schema/01_invoice.surql",
            "modules/billing/schema/02_payment.surql",
        ]
    );
    assert_eq!(
        BILLING_SCHEMA[0].sql,
        "DEFINE TABLE invoice SCHEMAFULL;\nDEFINE FIELD total_cents ON TABLE invoice TYPE int;\n"
    );
    assert_eq!(
        BILLING_SCHEMA[1].sql,
        "DEFINE TABLE payment SCHEMAFULL;\nDEFINE FIELD invoice ON TABLE payment TYPE record<invoice>;\n"
    );

    assert_eq!(
        SEEDS_STATIC.iter().map(|f| f.key).collect::<Vec<_>>(),
        vec!["seed/01_init.surql", "seed/02_demo.surql"]
    );
    assert_eq!(
        SEEDS_STATIC[0].sql,
        "CREATE user:alice SET email = \"alice@example.test\";\n"
    );
    assert_eq!(
        SEEDS_STATIC[1].sql,
        "CREATE post:welcome SET author = user:alice, title = \"Welcome\";\n"
    );

    assert_eq!(
        BILLING_SEEDS.iter().map(|f| f.key).collect::<Vec<_>>(),
        vec!["modules/billing/seed/01_plans.surql"]
    );
    assert_eq!(
        BILLING_SEEDS[0].sql,
        "CREATE plan:starter SET price_cents = 0;\nCREATE plan:pro SET price_cents = 1900;\n"
    );
}

#[test]
fn collector_matches_macro_output_and_rejects_hostile_inputs() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let collected = collect_surql_files(
        &manifest_dir,
        "tests/fixtures/database/schema",
        "tests/fixtures/database",
    )
    .expect("collect fixture schema");

    assert_eq!(
        collected.iter().map(|e| e.key.as_str()).collect::<Vec<_>>(),
        SCHEMA_CONST.iter().map(|f| f.key).collect::<Vec<_>>()
    );

    // Every emitted key is already a fixed point of normalize_embedded_tracking_key.
    for file in SCHEMA_CONST
        .iter()
        .chain(BILLING_SCHEMA.iter())
        .chain(SEEDS_STATIC.iter())
        .chain(BILLING_SEEDS.iter())
    {
        assert_eq!(
            normalize_embedded_tracking_key(file.key, DEFAULT_FOLDER).unwrap(),
            file.key
        );
    }

    // Negative collector verification for traversal & absolute paths.
    assert!(matches!(
        collect_surql_files(&manifest_dir, "../escape", DEFAULT_FOLDER),
        Err(EmbedError::InvalidDir {
            source: TrackingKeyError::ParentTraversal,
            ..
        })
    ));
    assert!(matches!(
        collect_surql_files(&manifest_dir, "/abs/schema", DEFAULT_FOLDER),
        Err(EmbedError::InvalidDir {
            source: TrackingKeyError::AbsolutePath,
            ..
        })
    ));
}

// ---------------------------------------------------------------------------
// Zero-dependency rustc compile-pass & compile-fail harness
// ---------------------------------------------------------------------------

static COMPILE_TEST_SEQ: AtomicU64 = AtomicU64::new(0);

struct TempWorkspace {
    root: PathBuf,
}

impl TempWorkspace {
    fn new(name: &str) -> Self {
        let seq = COMPILE_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let root = env::temp_dir().join(format!("claret_macros_it_{name}_{pid}_{seq}"));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create temp compile-test workspace");
        Self { root }
    }

    fn path(&self) -> &Path {
        &self.root
    }
}

impl Drop for TempWorkspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn find_profile_dir(exe: &Path) -> PathBuf {
    // Supports both Cargo 1.100+ (`<target>/<profile>/build/<pkg>/<hash>/out/<bin>`)
    // and classic Cargo (`<target>/<profile>/deps/<bin>`).
    for ancestor in exe.ancestors() {
        if let Some(name) = ancestor.file_name().and_then(|n| n.to_str()) {
            if name == "build" || name == "deps" {
                if let Some(profile_dir) = ancestor.parent() {
                    return profile_dir.to_path_buf();
                }
            }
        }
    }
    exe.parent()
        .and_then(Path::parent)
        .expect("locate Cargo profile directory")
        .to_path_buf()
}

fn scan_for_artifact(dir: &Path, depth: usize, prefix: &str, suffix: &str, out: &mut Vec<PathBuf>) {
    if depth == 0 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.filter_map(|e| e.ok()) {
        let path = entry.path();
        if path.is_dir() {
            scan_for_artifact(&path, depth - 1, prefix, suffix, out);
        } else if path.is_file() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                let exact = name == format!("{prefix}{suffix}");
                let hashed = name.starts_with(&format!("{prefix}-")) && name.ends_with(suffix);
                if exact || hashed {
                    out.push(path);
                }
            }
        }
    }
}

fn find_artifact(profile_dir: &Path, prefix: &str, suffix: &str) -> PathBuf {
    let mut matches = Vec::new();
    scan_for_artifact(profile_dir, 6, prefix, suffix, &mut matches);
    matches.sort();
    matches.pop().unwrap_or_else(|| {
        panic!(
            "could not locate {prefix}*{suffix} under {}",
            profile_dir.display()
        )
    })
}

fn compile_snippet(manifest_dir: &Path, src: &str) -> Result<(), String> {
    let exe = env::current_exe().expect("current_exe");
    let profile_dir = find_profile_dir(&exe);

    let core_rlib = find_artifact(&profile_dir, "libclaret_embed_core", ".rlib");
    let macro_prefix = format!("{}claret_macros", env::consts::DLL_PREFIX);
    let macro_dylib = find_artifact(&profile_dir, &macro_prefix, env::consts::DLL_SUFFIX);

    let core_dir = core_rlib.parent().expect("core_rlib parent");
    let macro_dir = macro_dylib.parent().expect("macro_dylib parent");

    let scratch = TempWorkspace::new("rustc");
    let src_path = scratch.path().join("snippet.rs");
    let out_path = scratch.path().join("libsnippet.rlib");
    fs::write(&src_path, src).expect("write snippet.rs");

    let rustc = env::var_os("RUSTC").unwrap_or_else(|| "rustc".into());
    let output = Command::new(rustc)
        .arg("--edition=2021")
        .arg("--crate-type=lib")
        .arg("--crate-name=claret_macro_snippet")
        .arg("-L")
        .arg(format!("dependency={}", core_dir.display()))
        .arg("-L")
        .arg(format!("dependency={}", macro_dir.display()))
        .arg("--extern")
        .arg(format!("claret_embed_core={}", core_rlib.display()))
        .arg("--extern")
        .arg(format!("claret_macros={}", macro_dylib.display()))
        .arg("-o")
        .arg(&out_path)
        .arg(&src_path)
        .env("CARGO_MANIFEST_DIR", manifest_dir)
        .output()
        .expect("spawn rustc");

    if output.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).into_owned())
    }
}

#[test]
fn compile_pass_default_database_folder_zero_and_one_arg_forms() {
    let ws = TempWorkspace::new("default_folder");
    fs::create_dir_all(ws.path().join("database/schema")).unwrap();
    fs::create_dir_all(ws.path().join("database/seed")).unwrap();
    fs::create_dir_all(ws.path().join("database/modules/billing/schema")).unwrap();
    fs::create_dir_all(ws.path().join("database/modules/billing/seed")).unwrap();

    fs::write(
        ws.path().join("database/schema/01_init.surql"),
        "DEFINE TABLE account;\n",
    )
    .unwrap();
    fs::write(
        ws.path().join("database/seed/01_init.surql"),
        "CREATE account:1;\n",
    )
    .unwrap();
    fs::write(
        ws.path().join("database/modules/billing/schema/a.surql"),
        "DEFINE TABLE bill;\n",
    )
    .unwrap();
    fs::write(
        ws.path().join("database/modules/billing/seed/01_init.surql"),
        "CREATE bill:1;\n",
    )
    .unwrap();

    let src = r#"
use claret_embed_core::EmbeddedSqlFile;
use claret_macros::{embed_schema, embed_seed};

const fn str_eq(a: &str, b: &str) -> bool {
    let a = a.as_bytes();
    let b = b.as_bytes();
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if a[i] != b[i] {
            return false;
        }
        i += 1;
    }
    true
}

pub const S0: &[EmbeddedSqlFile] = embed_schema!();
pub const S1: &[EmbeddedSqlFile] = embed_schema!("database/schema");
pub const S2: &[EmbeddedSqlFile] = embed_schema!("./database/schema");
pub const SB: &[EmbeddedSqlFile] = embed_schema!("./database/modules/billing/schema");

pub const D0: &[EmbeddedSqlFile] = embed_seed!();
pub const D1: &[EmbeddedSqlFile] = embed_seed!("database/seed");
pub const DB: &[EmbeddedSqlFile] = embed_seed!("./database/modules/billing/seed");

const _: () = {
    assert!(S0.len() == 1);
    assert!(str_eq(S0[0].key, "schema/01_init.surql"));
    assert!(str_eq(S0[0].sql, "DEFINE TABLE account;\n"));

    assert!(S1.len() == 1 && str_eq(S1[0].key, "schema/01_init.surql"));
    assert!(S2.len() == 1 && str_eq(S2[0].key, "schema/01_init.surql"));
    assert!(SB.len() == 1 && str_eq(SB[0].key, "modules/billing/schema/a.surql"));

    assert!(D0.len() == 1 && str_eq(D0[0].key, "seed/01_init.surql"));
    assert!(D1.len() == 1 && str_eq(D1[0].key, "seed/01_init.surql"));
    assert!(DB.len() == 1 && str_eq(DB[0].key, "modules/billing/seed/01_init.surql"));
};
"#;

    if let Err(stderr) = compile_snippet(ws.path(), src) {
        panic!("expected default-folder macro invocation to compile cleanly, got:\n{stderr}");
    }
}

#[test]
fn compile_fail_rejects_traversal_absolute_backslash_missing_and_bad_syntax() {
    let ws = TempWorkspace::new("compile_fail");
    fs::create_dir_all(ws.path().join("database/schema")).unwrap();
    fs::write(
        ws.path().join("database/schema/a.surql"),
        "DEFINE TABLE ok;\n",
    )
    .unwrap();

    let cases: &[(&str, &str)] = &[
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!("../escape");"#,
            "parent-directory traversal",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!("database/../escape");"#,
            "parent-directory traversal",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!("/abs/schema");"#,
            "path must be relative",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!("C:database/schema");"#,
            "path must be relative",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!("database\\schema");"#,
            "backslashes",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!("database/schema/");"#,
            "trailing slash",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!("database//schema");"#,
            "empty segments",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!("");"#,
            "empty",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!("   ");"#,
            "empty",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!(".");"#,
            "must not be '.'",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!("database/.");"#,
            "must not be '.'",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!("database/schema\0");"#,
            "control characters",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!("database/schema\u{0085}");"#,
            "control characters",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!("database/schema", folder = "../bad");"#,
            "invalid folder path",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_seed!("../escape");"#,
            "embed_seed!",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_seed!("/etc");"#,
            "embed_seed!",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!("database/missing");"#,
            "does not exist",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!("database/schema", bogus = "x");"#,
            "unknown option",
        ),
        (
            r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!(123);"#,
            "expected a string literal",
        ),
    ];

    for (snippet, expected_substr) in cases {
        let stderr = compile_snippet(ws.path(), snippet)
            .expect_err(&format!("expected compile failure for snippet: {snippet}"));
        assert!(
            stderr.contains(expected_substr),
            "expected stderr for `{snippet}` to contain {expected_substr:?}, got:\n{stderr}"
        );
    }
}

#[cfg(unix)]
#[test]
fn compile_fail_rejects_symlinks_escaping_manifest_root() {
    use std::os::unix::fs::symlink;

    let outer = TempWorkspace::new("compile_fail_symlink");
    let crate_root = outer.path().join("crate_root");
    let outside = outer.path().join("outside");
    fs::create_dir_all(crate_root.join("database/schema")).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("secret.surql"), "DEFINE TABLE secret;\n").unwrap();

    // 1. Escaping file symlink inside schema directory
    let link_file = crate_root.join("database/schema/escape.surql");
    symlink(outside.join("secret.surql"), &link_file).unwrap();
    let stderr = compile_snippet(
        &crate_root,
        r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!("database/schema");"#,
    )
    .expect_err("expected compile failure on escaping file symlink");
    assert!(
        stderr.contains("escapes manifest root"),
        "expected symlink escape diagnostic, got:\n{stderr}"
    );
    fs::remove_file(&link_file).unwrap();

    // 2. Escaping directory symlink as target itself
    let link_dir = crate_root.join("database/escaped_seed");
    symlink(&outside, &link_dir).unwrap();
    let stderr = compile_snippet(
        &crate_root,
        r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_seed!("database/escaped_seed");"#,
    )
    .expect_err("expected compile failure on escaping target directory symlink");
    assert!(
        stderr.contains("escapes manifest root"),
        "expected symlink escape diagnostic, got:\n{stderr}"
    );
    fs::remove_file(&link_dir).unwrap();

    // 3. Symlink cycle inside manifest root
    let cycle = crate_root.join("database/schema/loop_here");
    symlink(crate_root.join("database/schema"), &cycle).unwrap();
    let stderr = compile_snippet(
        &crate_root,
        r#"pub static X: &[claret_embed_core::EmbeddedSqlFile] = claret_macros::embed_schema!("database/schema");"#,
    )
    .expect_err("expected compile failure on symlink cycle");
    assert!(
        stderr.contains("symlink cycle"),
        "expected symlink cycle diagnostic, got:\n{stderr}"
    );
}
