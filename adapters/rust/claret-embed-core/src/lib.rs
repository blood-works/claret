//! Zero-dependency tracking-key normalization and deterministic `.surql`
//! collector backing `claret-macros` (`K41`).
//!
//! This crate intentionally depends only on the Rust standard library so it
//! compiles and tests cleanly in 100% offline environments.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

use std::collections::HashSet;
use std::error::Error;
use std::fmt;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

/// Default Claret / SurrealKit project folder stripped from tracking keys.
pub const DEFAULT_FOLDER: &str = "database";

/// Default relative directory embedded by `embed_schema!()`.
pub const DEFAULT_SCHEMA_DIR: &str = "database/schema";

/// Default relative directory embedded by `embed_seed!()`.
pub const DEFAULT_SEED_DIR: &str = "database/seed";

/// A compile-time embedded `.surql` file emitted by `embed_schema!` and
/// `embed_seed!`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct EmbeddedSqlFile {
    /// Folder-relative tracking key matching Claret's
    /// `normalize_embedded_tracking_key` and SurrealKit's CLI tracking keys
    /// (for example `"schema/01_users.surql"` or
    /// `"modules/billing/seed/01_plans.surql"`).
    pub key: &'static str,
    /// Raw `.surql` source text baked in at compile time via `include_str!`.
    pub sql: &'static str,
}

/// A discovered `.surql` file returned by [`collect_surql_files`], pairing its
/// normalized tracking key with its validated canonical path on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmbeddedEntry {
    /// Folder-relative tracking key produced by
    /// [`normalize_embedded_tracking_key`].
    pub key: String,
    /// Canonicalized absolute path on disk, verified to remain inside the
    /// manifest root.
    pub abs_path: PathBuf,
}

/// Rejection reasons returned by [`normalize_embedded_tracking_key`] and
/// [`validate_relative_path`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TrackingKeyError {
    /// Path or folder is empty or contains only whitespace.
    Empty,
    /// Path or folder is absolute (leading `/`) or carries a Windows drive
    /// prefix (`C:...`).
    AbsolutePath,
    /// Path or folder contains a backslash (`\`).
    Backslash,
    /// Path or folder contains an ASCII or non-ASCII Unicode control character.
    ControlChar,
    /// Path or folder ends with a trailing slash (`/`).
    TrailingSlash,
    /// Path or folder contains an empty segment (`//`).
    EmptySegment,
    /// Path or folder contains a parent-directory traversal segment (`..`).
    ParentTraversal,
    /// Path or folder is `.` or ends with `/.`.
    TrailingDot,
    /// Stripping the folder prefix leaves no remaining path segments (for
    /// example `raw_path == "database"` with `folder == "database"`).
    MatchesFolderOnly,
}

impl fmt::Display for TrackingKeyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty => write!(f, "path must not be empty or whitespace-only"),
            Self::AbsolutePath => {
                write!(f, "path must be relative (absolute paths and Windows drive prefixes are forbidden)")
            }
            Self::Backslash => write!(f, "path must use forward slashes ('/'), not backslashes ('\\')"),
            Self::ControlChar => write!(f, "path must not contain ASCII or Unicode control characters"),
            Self::TrailingSlash => write!(f, "path must not have a trailing slash ('/')"),
            Self::EmptySegment => write!(f, "path must not contain empty segments ('//')"),
            Self::ParentTraversal => write!(f, "path must not contain parent-directory traversal ('..')"),
            Self::TrailingDot => write!(f, "path must not be '.' or end with '/.'"),
            Self::MatchesFolderOnly => {
                write!(f, "path must point to an entry inside the configured folder, not the folder itself")
            }
        }
    }
}

impl Error for TrackingKeyError {}

/// Errors produced while validating and walking a `.surql` directory via
/// [`collect_surql_files`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EmbedError {
    /// The directory argument failed relative-path validation.
    InvalidDir {
        /// The rejected relative directory string.
        path: String,
        /// The underlying validation error.
        source: TrackingKeyError,
    },
    /// The `folder` argument failed relative-path validation.
    InvalidFolder {
        /// The rejected folder string.
        folder: String,
        /// The underlying validation error.
        source: TrackingKeyError,
    },
    /// A discovered `.surql` path failed tracking-key normalization.
    InvalidTrackingKey {
        /// The rejected logical relative path.
        path: String,
        /// The underlying validation error.
        source: TrackingKeyError,
    },
    /// The manifest root directory does not exist or cannot be canonicalized.
    InvalidRoot {
        /// The manifest root path provided by the caller.
        root: PathBuf,
        /// Human-readable error detail.
        message: String,
    },
    /// The requested relative directory does not exist under the manifest root.
    DirectoryNotFound {
        /// The missing target directory path.
        path: PathBuf,
    },
    /// The target path exists but is not a directory.
    NotADirectory {
        /// The non-directory path.
        path: PathBuf,
    },
    /// A target directory or symlink resolves outside the manifest root.
    SymlinkEscape {
        /// The path encountered inside the walked directory.
        path: PathBuf,
        /// The resolved or declared target path outside the root.
        target: PathBuf,
        /// The canonical manifest root that must not be escaped.
        root: PathBuf,
    },
    /// A symlink points to a nonexistent target inside the manifest root.
    BrokenSymlink {
        /// The broken symlink path.
        path: PathBuf,
        /// The raw symlink target.
        target: PathBuf,
    },
    /// A symlink cycle was encountered while walking the directory tree.
    SymlinkCycle {
        /// The symlink path that creates a cycle.
        path: PathBuf,
        /// The already-active canonical directory it points to.
        target: PathBuf,
    },
    /// A directory entry or canonical path is not valid UTF-8.
    NonUtf8Path {
        /// The non-UTF-8 path.
        path: PathBuf,
    },
    /// Two discovered files normalized to the same tracking key.
    DuplicateTrackingKey {
        /// The colliding tracking key.
        key: String,
    },
    /// An unexpected filesystem I/O failure occurred.
    Io {
        /// The path associated with the I/O error.
        path: PathBuf,
        /// Human-readable error detail.
        message: String,
    },
}

impl fmt::Display for EmbedError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidDir { path, source } => {
                write!(f, "invalid embedded directory path {path:?}: {source}")
            }
            Self::InvalidFolder { folder, source } => {
                write!(f, "invalid folder path {folder:?}: {source}")
            }
            Self::InvalidTrackingKey { path, source } => {
                write!(f, "invalid tracking key for {path:?}: {source}")
            }
            Self::InvalidRoot { root, message } => {
                write!(f, "invalid manifest root {}: {message}", root.display())
            }
            Self::DirectoryNotFound { path } => {
                write!(f, "embedded directory does not exist: {}", path.display())
            }
            Self::NotADirectory { path } => {
                write!(f, "embedded path is not a directory: {}", path.display())
            }
            Self::SymlinkEscape { path, target, root } => write!(
                f,
                "symlink {} resolves to {} which escapes manifest root {}",
                path.display(),
                target.display(),
                root.display()
            ),
            Self::BrokenSymlink { path, target } => write!(
                f,
                "broken symlink {} points to missing target {}",
                path.display(),
                target.display()
            ),
            Self::SymlinkCycle { path, target } => write!(
                f,
                "symlink cycle detected at {} pointing back to {}",
                path.display(),
                target.display()
            ),
            Self::NonUtf8Path { path } => {
                write!(f, "path is not valid UTF-8 and cannot be embedded: {}", path.display())
            }
            Self::DuplicateTrackingKey { key } => {
                write!(f, "duplicate embedded tracking key detected: {key:?}")
            }
            Self::Io { path, message } => {
                write!(f, "I/O error accessing {}: {message}", path.display())
            }
        }
    }
}

impl Error for EmbedError {}

fn has_windows_drive_prefix(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

/// Validates and parses a slash-separated relative path into clean segments,
/// matching Claret's `lib/families.blood::fam_parse_rel_segments` plus Unicode
/// C1 control-character rejection.
pub fn validate_relative_path(raw: &str) -> Result<Vec<String>, TrackingKeyError> {
    if raw.is_empty() || raw.trim().is_empty() {
        return Err(TrackingKeyError::Empty);
    }
    if raw.chars().any(char::is_control) {
        return Err(TrackingKeyError::ControlChar);
    }
    if raw.contains('\\') {
        return Err(TrackingKeyError::Backslash);
    }
    if raw.starts_with('/') || has_windows_drive_prefix(raw) {
        return Err(TrackingKeyError::AbsolutePath);
    }
    if raw.ends_with('/') {
        return Err(TrackingKeyError::TrailingSlash);
    }
    if raw == "." || raw.ends_with("/.") {
        return Err(TrackingKeyError::TrailingDot);
    }

    let mut clean = Vec::new();
    for seg in raw.split('/') {
        if seg.is_empty() {
            return Err(TrackingKeyError::EmptySegment);
        }
        if seg == ".." {
            return Err(TrackingKeyError::ParentTraversal);
        }
        if seg == "." {
            continue;
        }
        clean.push(seg.to_string());
    }
    if clean.is_empty() {
        return Err(TrackingKeyError::Empty);
    }
    Ok(clean)
}

/// Normalizes an embedded schema or seed asset path to Claret / SurrealKit's
/// folder-relative tracking key.
///
/// Mirrors `lib/families.blood::normalize_embedded_tracking_key` byte-for-byte
/// (and also rejects non-ASCII Unicode control characters):
///
/// - `./database/schema/a.surql` (`folder = "database"`) -> `schema/a.surql`
/// - `database/seed/01_init.surql` (`folder = "database"`) -> `seed/01_init.surql`
/// - `./database/modules/billing/schema/a.surql` (`folder = "database"`) -> `modules/billing/schema/a.surql`
/// - `./database/modules/billing/seed/01_init.surql` (`folder = "database"`) -> `modules/billing/seed/01_init.surql`
/// - `schema/a.surql` (`folder = "database"`) -> `schema/a.surql`
/// - `database/database/schema/a.surql` (`folder = "database"`) -> `database/schema/a.surql` (prefix stripped once)
pub fn normalize_embedded_tracking_key(
    raw_path: &str,
    folder: &str,
) -> Result<String, TrackingKeyError> {
    let path_segs = validate_relative_path(raw_path)?;
    let folder_segs = validate_relative_path(folder)?;

    let matches_folder = path_segs.len() >= folder_segs.len()
        && path_segs
            .iter()
            .zip(folder_segs.iter())
            .all(|(p, f)| p == f);

    if matches_folder {
        if path_segs.len() == folder_segs.len() {
            return Err(TrackingKeyError::MatchesFolderOnly);
        }
        return Ok(path_segs[folder_segs.len()..].join("/"));
    }

    Ok(path_segs.join("/"))
}

fn lexically_normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Prefix(prefix) => out.push(prefix.as_os_str()),
            Component::RootDir => out.push(comp.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push(comp.as_os_str());
                }
            }
            Component::Normal(part) => out.push(part),
        }
    }
    out
}

fn classify_broken_symlink(
    link_path: &Path,
    canonical_parent: &Path,
    canonical_root: &Path,
) -> EmbedError {
    match fs::read_link(link_path) {
        Ok(raw_target) => {
            let candidate = if raw_target.is_absolute() {
                lexically_normalize(&raw_target)
            } else {
                lexically_normalize(&canonical_parent.join(&raw_target))
            };
            if !candidate.starts_with(canonical_root) {
                EmbedError::SymlinkEscape {
                    path: link_path.to_path_buf(),
                    target: raw_target,
                    root: canonical_root.to_path_buf(),
                }
            } else {
                EmbedError::BrokenSymlink {
                    path: link_path.to_path_buf(),
                    target: raw_target,
                }
            }
        }
        Err(err) => EmbedError::Io {
            path: link_path.to_path_buf(),
            message: err.to_string(),
        },
    }
}

fn check_contained(
    entry_path: &Path,
    resolved: &Path,
    canonical_root: &Path,
) -> Result<(), EmbedError> {
    if !resolved.starts_with(canonical_root) {
        return Err(EmbedError::SymlinkEscape {
            path: entry_path.to_path_buf(),
            target: resolved.to_path_buf(),
            root: canonical_root.to_path_buf(),
        });
    }
    Ok(())
}

/// Validates `rel_dir` and `folder`, resolves `rel_dir` relative to
/// `manifest_dir`, verifies that neither the target directory nor any walked
/// symlink escapes `manifest_dir`, and collects all `.surql` files in
/// deterministic sorted lexical tracking-key order.
pub fn collect_surql_files(
    manifest_dir: &Path,
    rel_dir: &str,
    folder: &str,
) -> Result<Vec<EmbeddedEntry>, EmbedError> {
    let dir_segs = validate_relative_path(rel_dir).map_err(|source| EmbedError::InvalidDir {
        path: rel_dir.to_string(),
        source,
    })?;
    let _folder_segs =
        validate_relative_path(folder).map_err(|source| EmbedError::InvalidFolder {
            folder: folder.to_string(),
            source,
        })?;

    let canonical_root = fs::canonicalize(manifest_dir).map_err(|err| EmbedError::InvalidRoot {
        root: manifest_dir.to_path_buf(),
        message: err.to_string(),
    })?;
    if !canonical_root.is_dir() {
        return Err(EmbedError::InvalidRoot {
            root: manifest_dir.to_path_buf(),
            message: "manifest root is not a directory".to_string(),
        });
    }

    let mut target_dir = canonical_root.clone();
    for seg in &dir_segs {
        target_dir.push(seg);
    }

    let target_sym_meta = match fs::symlink_metadata(&target_dir) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            // Check whether any intermediate path segment is an escaping or broken symlink
            // before reporting NotFound (prevents probing outside the manifest root).
            let mut probe = canonical_root.clone();
            for seg in &dir_segs {
                let parent = probe.clone();
                probe.push(seg);
                if let Ok(meta) = fs::symlink_metadata(&probe) {
                    if meta.file_type().is_symlink() {
                        match fs::canonicalize(&probe) {
                            Ok(canon) => check_contained(&probe, &canon, &canonical_root)?,
                            Err(canon_err) if canon_err.kind() == io::ErrorKind::NotFound => {
                                return Err(classify_broken_symlink(&probe, &parent, &canonical_root));
                            }
                            Err(_) => {}
                        }
                    }
                }
            }
            return Err(EmbedError::DirectoryNotFound { path: target_dir });
        }
        Err(err) => {
            return Err(EmbedError::Io {
                path: target_dir,
                message: err.to_string(),
            });
        }
    };

    let canonical_target = match fs::canonicalize(&target_dir) {
        Ok(canon) => canon,
        Err(err) if err.kind() == io::ErrorKind::NotFound && target_sym_meta.file_type().is_symlink() => {
            let parent = target_dir.parent().unwrap_or(&canonical_root);
            let canonical_parent = fs::canonicalize(parent).unwrap_or_else(|_| parent.to_path_buf());
            return Err(classify_broken_symlink(&target_dir, &canonical_parent, &canonical_root));
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            return Err(EmbedError::DirectoryNotFound { path: target_dir });
        }
        Err(err) => {
            return Err(EmbedError::Io {
                path: target_dir,
                message: err.to_string(),
            });
        }
    };

    check_contained(&target_dir, &canonical_target, &canonical_root)?;
    if !canonical_target.is_dir() {
        return Err(EmbedError::NotADirectory { path: target_dir });
    }

    let logical_prefix = dir_segs.join("/");
    let mut active_dirs = HashSet::new();
    active_dirs.insert(canonical_target.clone());

    let mut entries = Vec::new();
    walk_dir_deterministic(
        &canonical_root,
        &canonical_target,
        &logical_prefix,
        folder,
        &mut active_dirs,
        &mut entries,
    )?;

    entries.sort_by(|a, b| a.key.cmp(&b.key));

    for pair in entries.windows(2) {
        if pair[0].key == pair[1].key {
            return Err(EmbedError::DuplicateTrackingKey {
                key: pair[0].key.clone(),
            });
        }
    }

    Ok(entries)
}

fn walk_dir_deterministic(
    canonical_root: &Path,
    current_dir: &Path,
    logical_prefix: &str,
    folder: &str,
    active_dirs: &mut HashSet<PathBuf>,
    out: &mut Vec<EmbeddedEntry>,
) -> Result<(), EmbedError> {
    let read_dir = fs::read_dir(current_dir).map_err(|err| EmbedError::Io {
        path: current_dir.to_path_buf(),
        message: err.to_string(),
    })?;

    let mut children: Vec<(String, PathBuf)> = Vec::new();
    for entry_res in read_dir {
        let entry = entry_res.map_err(|err| EmbedError::Io {
            path: current_dir.to_path_buf(),
            message: err.to_string(),
        })?;
        let entry_path = entry.path();
        let file_name_os = entry.file_name();
        let Some(file_name) = file_name_os.to_str() else {
            return Err(EmbedError::NonUtf8Path { path: entry_path });
        };
        children.push((file_name.to_string(), entry_path));
    }

    children.sort_by(|a, b| a.0.cmp(&b.0));

    for (file_name, entry_path) in children {
        let child_logical = format!("{logical_prefix}/{file_name}");
        let sym_meta = fs::symlink_metadata(&entry_path).map_err(|err| EmbedError::Io {
            path: entry_path.clone(),
            message: err.to_string(),
        })?;

        let (resolved, is_dir, is_file) = if sym_meta.file_type().is_symlink() {
            let resolved = match fs::canonicalize(&entry_path) {
                Ok(canon) => canon,
                Err(err) if err.kind() == io::ErrorKind::NotFound => {
                    return Err(classify_broken_symlink(&entry_path, current_dir, canonical_root));
                }
                Err(err) => {
                    return Err(EmbedError::Io {
                        path: entry_path,
                        message: err.to_string(),
                    });
                }
            };
            check_contained(&entry_path, &resolved, canonical_root)?;
            let target_meta = fs::metadata(&resolved).map_err(|err| EmbedError::Io {
                path: resolved.clone(),
                message: err.to_string(),
            })?;
            (resolved, target_meta.is_dir(), target_meta.is_file())
        } else if sym_meta.is_dir() {
            let resolved = fs::canonicalize(&entry_path).map_err(|err| EmbedError::Io {
                path: entry_path.clone(),
                message: err.to_string(),
            })?;
            check_contained(&entry_path, &resolved, canonical_root)?;
            (resolved, true, false)
        } else if sym_meta.is_file() {
            if Path::new(&file_name).extension().and_then(|s| s.to_str()) != Some("surql") {
                continue;
            }
            let resolved = fs::canonicalize(&entry_path).map_err(|err| EmbedError::Io {
                path: entry_path.clone(),
                message: err.to_string(),
            })?;
            check_contained(&entry_path, &resolved, canonical_root)?;
            (resolved, false, true)
        } else {
            continue;
        };

        if is_dir {
            if !active_dirs.insert(resolved.clone()) {
                return Err(EmbedError::SymlinkCycle {
                    path: entry_path,
                    target: resolved,
                });
            }
            let res = walk_dir_deterministic(
                canonical_root,
                &resolved,
                &child_logical,
                folder,
                active_dirs,
                out,
            );
            active_dirs.remove(&resolved);
            res?;
        } else if is_file {
            if Path::new(&file_name).extension().and_then(|s| s.to_str()) != Some("surql") {
                continue;
            }
            if resolved.to_str().is_none() {
                return Err(EmbedError::NonUtf8Path { path: resolved });
            }
            let key = normalize_embedded_tracking_key(&child_logical, folder).map_err(|source| {
                EmbedError::InvalidTrackingKey {
                    path: child_logical,
                    source,
                }
            })?;
            out.push(EmbeddedEntry {
                key,
                abs_path: resolved,
            });
        }
    }

    Ok(())
}

/// Parses a Rust string literal token (`"..."` or `r#"..."#`) without external
/// dependencies, rejecting byte/C-string literals, non-strings, and suffixes.
pub fn parse_rust_str_literal(token_text: &str) -> Result<String, String> {
    if let Some(rest) = token_text.strip_prefix('r') {
        let hashes = rest.bytes().take_while(|&b| b == b'#').count();
        let after_hashes = &rest[hashes..];
        if let Some(body_and_close) = after_hashes.strip_prefix('"') {
            let mut closing = String::with_capacity(hashes + 1);
            closing.push('"');
            for _ in 0..hashes {
                closing.push('#');
            }
            if let Some(raw_body) = body_and_close.strip_suffix(&closing) {
                if raw_body.contains(&closing) {
                    return Err("invalid raw string literal (premature closing delimiter)".to_string());
                }
                return Ok(raw_body.replace("\r\n", "\n"));
            }
            return Err("invalid raw string literal (unterminated or has suffix)".to_string());
        }
        return Err("expected a string literal".to_string());
    }

    let Some(rest) = token_text.strip_prefix('"') else {
        return Err("expected a string literal".to_string());
    };

    let mut out = String::with_capacity(rest.len());
    let mut chars = rest.chars().peekable();
    let mut closed = false;

    while let Some(ch) = chars.next() {
        match ch {
            '"' => {
                closed = true;
                break;
            }
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                    out.push('\n');
                } else {
                    out.push('\r');
                }
            }
            '\\' => {
                let Some(esc) = chars.next() else {
                    return Err("unterminated escape sequence in string literal".to_string());
                };
                match esc {
                    '\\' => out.push('\\'),
                    '"' => out.push('"'),
                    '\'' => out.push('\''),
                    'n' => out.push('\n'),
                    'r' => out.push('\r'),
                    't' => out.push('\t'),
                    '0' => out.push('\0'),
                    '\n' => {
                        while let Some(&ws) = chars.peek() {
                            if ws == ' ' || ws == '\t' || ws == '\n' || ws == '\r' {
                                chars.next();
                            } else {
                                break;
                            }
                        }
                    }
                    '\r' => {
                        if chars.peek() != Some(&'\n') {
                            return Err("invalid bare CR after '\\' in string literal".to_string());
                        }
                        chars.next();
                        while let Some(&ws) = chars.peek() {
                            if ws == ' ' || ws == '\t' || ws == '\n' || ws == '\r' {
                                chars.next();
                            } else {
                                break;
                            }
                        }
                    }
                    'x' => {
                        let hi = chars
                            .next()
                            .and_then(|c| c.to_digit(16))
                            .ok_or_else(|| "invalid \\x escape in string literal".to_string())?;
                        let lo = chars
                            .next()
                            .and_then(|c| c.to_digit(16))
                            .ok_or_else(|| "invalid \\x escape in string literal".to_string())?;
                        let val = (hi << 4) | lo;
                        if val > 0x7F {
                            return Err(
                                "\\x escape in Rust string literal must be <= 0x7F".to_string()
                            );
                        }
                        out.push(val as u8 as char);
                    }
                    'u' => {
                        if chars.next() != Some('{') {
                            return Err("expected '{' after \\u in string literal".to_string());
                        }
                        let mut val: u32 = 0;
                        let mut digits = 0usize;
                        let mut closed_brace = false;
                        for u_ch in chars.by_ref() {
                            if u_ch == '}' {
                                closed_brace = true;
                                break;
                            }
                            if u_ch == '_' {
                                if digits == 0 {
                                    return Err(
                                        "leading '_' not allowed in \\u{...} escape".to_string()
                                    );
                                }
                                continue;
                            }
                            let Some(d) = u_ch.to_digit(16) else {
                                return Err(
                                    "invalid hex digit in \\u{...} escape".to_string()
                                );
                            };
                            digits += 1;
                            if digits > 6 {
                                return Err("too many hex digits in \\u{...} escape".to_string());
                            }
                            val = (val << 4) | d;
                        }
                        if !closed_brace || digits == 0 {
                            return Err("unterminated or empty \\u{...} escape".to_string());
                        }
                        let Some(decoded) = char::from_u32(val) else {
                            return Err("invalid Unicode scalar value in \\u{...} escape".to_string());
                        };
                        out.push(decoded);
                    }
                    other => {
                        return Err(format!("unknown escape sequence '\\{other}' in string literal"));
                    }
                }
            }
            other => out.push(other),
        }
    }

    if !closed {
        return Err("unterminated string literal".to_string());
    }
    if chars.next().is_some() {
        return Err("string literal suffixes are not allowed".to_string());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

    struct TempDirGuard {
        path: PathBuf,
    }

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let n = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
            let pid = std::process::id();
            let path = std::env::temp_dir().join(format!("claret_embed_core_test_{label}_{pid}_{n}"));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).expect("create temp test dir");
            Self { path }
        }

        fn path(&self) -> &Path {
            &self.path
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn normalize_positive_cases_match_claret_and_surrealkit() {
        // Exact cases from lib/families_tests.blood and docs/adapters-m5.md §3.1
        assert_eq!(
            normalize_embedded_tracking_key("./database/schema/a.surql", DEFAULT_FOLDER),
            Ok("schema/a.surql".to_string())
        );
        assert_eq!(
            normalize_embedded_tracking_key("database/seed/01_init.surql", DEFAULT_FOLDER),
            Ok("seed/01_init.surql".to_string())
        );
        assert_eq!(
            normalize_embedded_tracking_key("database/seed/001.surql", DEFAULT_FOLDER),
            Ok("seed/001.surql".to_string())
        );
        assert_eq!(
            normalize_embedded_tracking_key(
                "./database/modules/billing/schema/a.surql",
                DEFAULT_FOLDER
            ),
            Ok("modules/billing/schema/a.surql".to_string())
        );
        assert_eq!(
            normalize_embedded_tracking_key(
                "./database/modules/billing/seed/01_init.surql",
                DEFAULT_FOLDER
            ),
            Ok("modules/billing/seed/01_init.surql".to_string())
        );
        assert_eq!(
            normalize_embedded_tracking_key(
                "database/modules/billing/seed/002.surql",
                DEFAULT_FOLDER
            ),
            Ok("modules/billing/seed/002.surql".to_string())
        );
        assert_eq!(
            normalize_embedded_tracking_key("schema/a.surql", DEFAULT_FOLDER),
            Ok("schema/a.surql".to_string())
        );
        assert_eq!(
            normalize_embedded_tracking_key("./schema/a.surql", DEFAULT_FOLDER),
            Ok("schema/a.surql".to_string())
        );
        assert_eq!(
            normalize_embedded_tracking_key("modules/billing/schema/a.surql", DEFAULT_FOLDER),
            Ok("modules/billing/schema/a.surql".to_string())
        );

        // Folder prefix stripped at most once
        assert_eq!(
            normalize_embedded_tracking_key("database/database/schema/a.surql", DEFAULT_FOLDER),
            Ok("database/schema/a.surql".to_string())
        );

        // Segment-boundary check: "database_extra" is NOT stripped by folder "database"
        assert_eq!(
            normalize_embedded_tracking_key("database_extra/schema/a.surql", DEFAULT_FOLDER),
            Ok("database_extra/schema/a.surql".to_string())
        );

        // Custom single- and multi-segment folder overrides
        assert_eq!(
            normalize_embedded_tracking_key("./db/schema/a.surql", "db"),
            Ok("schema/a.surql".to_string())
        );
        assert_eq!(
            normalize_embedded_tracking_key("./ops/db/modules/core/schema/a.surql", "ops/db"),
            Ok("modules/core/schema/a.surql".to_string())
        );
        assert_eq!(
            normalize_embedded_tracking_key("db/seed/001.surql", "./db"),
            Ok("seed/001.surql".to_string())
        );
    }

    #[test]
    fn normalize_rejects_all_hostile_paths_and_folders() {
        let hostile_paths = [
            ("../escape.surql", TrackingKeyError::ParentTraversal),
            ("../database/schema/a.surql", TrackingKeyError::ParentTraversal),
            ("database/schema/../secret.surql", TrackingKeyError::ParentTraversal),
            ("..", TrackingKeyError::ParentTraversal),
            ("/abs/a.surql", TrackingKeyError::AbsolutePath),
            ("/database/schema/a.surql", TrackingKeyError::AbsolutePath),
            ("/etc/passwd", TrackingKeyError::AbsolutePath),
            ("C:database/schema/a.surql", TrackingKeyError::AbsolutePath),
            ("c:/database/schema/a.surql", TrackingKeyError::AbsolutePath),
            ("a\\b.surql", TrackingKeyError::Backslash),
            ("database\\schema\\a.surql", TrackingKeyError::Backslash),
            ("schema/a.surql\u{0000}", TrackingKeyError::ControlChar),
            ("schema/a\n.surql", TrackingKeyError::ControlChar),
            ("schema/a\r.surql", TrackingKeyError::ControlChar),
            ("schema/a\t.surql", TrackingKeyError::ControlChar),
            ("schema/a\u{007f}.surql", TrackingKeyError::ControlChar),
            // Non-ASCII Unicode C1 control characters
            ("schema/a\u{0080}.surql", TrackingKeyError::ControlChar),
            ("schema/a\u{0085}.surql", TrackingKeyError::ControlChar),
            ("schema/a\u{009b}.surql", TrackingKeyError::ControlChar),
            ("", TrackingKeyError::Empty),
            ("   ", TrackingKeyError::Empty),
            ("database/", TrackingKeyError::TrailingSlash),
            ("database/schema/", TrackingKeyError::TrailingSlash),
            ("schema/a.surql/", TrackingKeyError::TrailingSlash),
            ("./", TrackingKeyError::TrailingSlash),
            (".", TrackingKeyError::TrailingDot),
            ("database/.", TrackingKeyError::TrailingDot),
            ("./.", TrackingKeyError::TrailingDot),
            ("database", TrackingKeyError::MatchesFolderOnly),
            ("./database", TrackingKeyError::MatchesFolderOnly),
            ("database//schema/a.surql", TrackingKeyError::EmptySegment),
            ("schema//a.surql", TrackingKeyError::EmptySegment),
        ];

        for (raw, expected_err) in hostile_paths {
            assert_eq!(
                normalize_embedded_tracking_key(raw, DEFAULT_FOLDER),
                Err(expected_err),
                "expected failure for path {raw:?}"
            );
        }

        let hostile_folders = [
            ("", TrackingKeyError::Empty),
            ("   ", TrackingKeyError::Empty),
            ("../database", TrackingKeyError::ParentTraversal),
            ("/database", TrackingKeyError::AbsolutePath),
            ("C:database", TrackingKeyError::AbsolutePath),
            ("database\\sub", TrackingKeyError::Backslash),
            ("database\u{0000}", TrackingKeyError::ControlChar),
            ("database\u{0085}", TrackingKeyError::ControlChar),
            ("database/", TrackingKeyError::TrailingSlash),
            (".", TrackingKeyError::TrailingDot),
            ("database/.", TrackingKeyError::TrailingDot),
            ("database//sub", TrackingKeyError::EmptySegment),
        ];

        for (folder, expected_err) in hostile_folders {
            assert_eq!(
                normalize_embedded_tracking_key("schema/a.surql", folder),
                Err(expected_err),
                "expected failure for folder {folder:?}"
            );
        }
    }

    #[test]
    fn collect_surql_files_sorts_deterministically_and_filters_non_surql() {
        let tmp = TempDirGuard::new("deterministic");
        let schema_dir = tmp.path().join("database/schema");
        let nested_dir = schema_dir.join("nested");
        fs::create_dir_all(&nested_dir).unwrap();

        fs::write(schema_dir.join("02_posts.surql"), "DEFINE TABLE post;\n").unwrap();
        fs::write(schema_dir.join("01_users.surql"), "DEFINE TABLE user;\n").unwrap();
        fs::write(nested_dir.join("03_idx.surql"), "DEFINE INDEX i ON TABLE post;\n").unwrap();
        fs::write(schema_dir.join("README.md"), "# ignored\n").unwrap();
        fs::write(schema_dir.join("notes.surql.bak"), "-- ignored\n").unwrap();

        let entries = collect_surql_files(tmp.path(), "./database/schema", DEFAULT_FOLDER).unwrap();
        let keys: Vec<&str> = entries.iter().map(|e| e.key.as_str()).collect();
        assert_eq!(
            keys,
            vec![
                "schema/01_users.surql",
                "schema/02_posts.surql",
                "schema/nested/03_idx.surql",
            ]
        );
    }

    #[test]
    fn collect_surql_files_rejects_traversal_and_absolute_dirs() {
        let tmp = TempDirGuard::new("reject_paths");

        let err_parent = collect_surql_files(tmp.path(), "../escape", DEFAULT_FOLDER).unwrap_err();
        assert!(matches!(
            err_parent,
            EmbedError::InvalidDir {
                source: TrackingKeyError::ParentTraversal,
                ..
            }
        ));

        let err_abs = collect_surql_files(tmp.path(), "/etc", DEFAULT_FOLDER).unwrap_err();
        assert!(matches!(
            err_abs,
            EmbedError::InvalidDir {
                source: TrackingKeyError::AbsolutePath,
                ..
            }
        ));

        let err_bs =
            collect_surql_files(tmp.path(), "database\\schema", DEFAULT_FOLDER).unwrap_err();
        assert!(matches!(
            err_bs,
            EmbedError::InvalidDir {
                source: TrackingKeyError::Backslash,
                ..
            }
        ));

        let err_folder =
            collect_surql_files(tmp.path(), "database/schema", "../bad").unwrap_err();
        assert!(matches!(
            err_folder,
            EmbedError::InvalidFolder {
                source: TrackingKeyError::ParentTraversal,
                ..
            }
        ));
    }

    #[cfg(unix)]
    #[test]
    fn collect_surql_files_rejects_escaping_symlinks_and_cycles_but_allows_in_root_symlinks() {
        use std::os::unix::fs::symlink;

        let outer = TempDirGuard::new("symlink_outer");
        let root = outer.path().join("crate_root");
        let outside = outer.path().join("outside");
        fs::create_dir_all(root.join("database/schema")).unwrap();
        fs::create_dir_all(root.join("database/shared")).unwrap();
        fs::create_dir_all(&outside).unwrap();

        fs::write(outside.join("secret.surql"), "DEFINE TABLE secret;\n").unwrap();
        fs::write(
            root.join("database/shared/common.surql"),
            "DEFINE TABLE common;\n",
        )
        .unwrap();

        // 1. Valid symlink pointing INSIDE manifest root is allowed.
        let in_root_link = root.join("database/schema/01_common.surql");
        symlink(root.join("database/shared/common.surql"), &in_root_link).unwrap();
        let ok = collect_surql_files(&root, "database/schema", DEFAULT_FOLDER).unwrap();
        assert_eq!(ok.len(), 1);
        assert_eq!(ok[0].key, "schema/01_common.surql");
        fs::remove_file(&in_root_link).unwrap();

        // 2. Escaping file symlink is rejected.
        let escaping_file = root.join("database/schema/escape.surql");
        symlink(outside.join("secret.surql"), &escaping_file).unwrap();
        let err = collect_surql_files(&root, "database/schema", DEFAULT_FOLDER).unwrap_err();
        assert!(
            matches!(err, EmbedError::SymlinkEscape { .. }),
            "expected SymlinkEscape, got {err:?}"
        );
        fs::remove_file(&escaping_file).unwrap();

        // 3. Escaping directory symlink is rejected.
        let escaping_dir = root.join("database/schema/escape_dir");
        symlink(&outside, &escaping_dir).unwrap();
        let err = collect_surql_files(&root, "database/schema", DEFAULT_FOLDER).unwrap_err();
        assert!(
            matches!(err, EmbedError::SymlinkEscape { .. }),
            "expected SymlinkEscape, got {err:?}"
        );
        fs::remove_file(&escaping_dir).unwrap();

        // 4. Broken symlink pointing outside manifest root is rejected as SymlinkEscape.
        let broken_escape = root.join("database/schema/dangling_escape.surql");
        symlink(outside.join("missing.surql"), &broken_escape).unwrap();
        let err = collect_surql_files(&root, "database/schema", DEFAULT_FOLDER).unwrap_err();
        assert!(
            matches!(err, EmbedError::SymlinkEscape { .. }),
            "expected SymlinkEscape for broken outside symlink, got {err:?}"
        );
        fs::remove_file(&broken_escape).unwrap();

        // 5. Symlinked root target directory itself escaping root is rejected.
        let escaping_target = root.join("database/evil_schema");
        symlink(&outside, &escaping_target).unwrap();
        let err = collect_surql_files(&root, "database/evil_schema", DEFAULT_FOLDER).unwrap_err();
        assert!(
            matches!(err, EmbedError::SymlinkEscape { .. }),
            "expected SymlinkEscape for escaping target dir, got {err:?}"
        );
        fs::remove_file(&escaping_target).unwrap();

        // 6. Symlink to a sibling directory sharing the root's string prefix (crate_root_evil)
        // must still be rejected by component-boundary starts_with.
        let sibling_prefix = outer.path().join("crate_root_evil");
        fs::create_dir_all(&sibling_prefix).unwrap();
        fs::write(sibling_prefix.join("leak.surql"), "DEFINE TABLE leak;\n").unwrap();
        let prefix_link = root.join("database/schema/prefix_leak.surql");
        symlink(sibling_prefix.join("leak.surql"), &prefix_link).unwrap();
        let err = collect_surql_files(&root, "database/schema", DEFAULT_FOLDER).unwrap_err();
        assert!(
            matches!(err, EmbedError::SymlinkEscape { .. }),
            "expected SymlinkEscape for prefix-sibling dir, got {err:?}"
        );
        fs::remove_file(&prefix_link).unwrap();

        // 7. Symlink cycle inside manifest root is rejected cleanly (no stack overflow).
        let cycle_link = root.join("database/schema/loop_back");
        symlink(root.join("database/schema"), &cycle_link).unwrap();
        let err = collect_surql_files(&root, "database/schema", DEFAULT_FOLDER).unwrap_err();
        assert!(
            matches!(err, EmbedError::SymlinkCycle { .. }),
            "expected SymlinkCycle, got {err:?}"
        );
        fs::remove_file(&cycle_link).unwrap();
    }

    #[test]
    fn parse_rust_str_literal_handles_regular_escaped_and_raw_strings() {
        assert_eq!(parse_rust_str_literal(r#""database/schema""#).unwrap(), "database/schema");
        assert_eq!(
            parse_rust_str_literal(r#""a\"b\\c\nd\re\tf\0\x41\u{0042}""#).unwrap(),
            "a\"b\\c\nd\re\tf\0AB"
        );
        assert_eq!(parse_rust_str_literal("r\"database/schema\"").unwrap(), "database/schema");
        assert_eq!(
            parse_rust_str_literal("r#\"a \"quoted\" path\"#").unwrap(),
            "a \"quoted\" path"
        );
        assert_eq!(
            parse_rust_str_literal("\"foo\\\n   bar\"").unwrap(),
            "foobar"
        );

        assert!(parse_rust_str_literal("b\"bytes\"").is_err());
        assert!(parse_rust_str_literal("c\"cstr\"").is_err());
        assert!(parse_rust_str_literal("'a'").is_err());
        assert!(parse_rust_str_literal("123").is_err());
        assert!(parse_rust_str_literal("\"foo\"suffix").is_err());
        assert!(parse_rust_str_literal("r#\"foo\"#bar\"#").is_err());
        assert!(parse_rust_str_literal("\"\\x80\"").is_err());
    }
}
