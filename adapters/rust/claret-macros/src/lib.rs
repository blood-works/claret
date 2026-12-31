//! Zero-dependency Rust proc-macros (`embed_schema!`, `embed_seed!`) for
//! Claret (`K41`).
//!
//! Both macros resolve directories relative to `CARGO_MANIFEST_DIR`, validate
//! paths and symlinks strictly within the manifest root, walk `.surql` files in
//! deterministic sorted lexical order, compute folder-relative tracking keys
//! matching `lib/families.blood::normalize_embedded_tracking_key`, and expand
//! to a `&'static [::claret_embed_core::EmbeddedSqlFile]` slice whose SQL
//! payloads are baked in via `::core::include_str!`.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

extern crate proc_macro;

use std::env;
use std::path::PathBuf;

use claret_embed_core::{
    collect_surql_files, parse_rust_str_literal, EmbeddedEntry, DEFAULT_FOLDER, DEFAULT_SCHEMA_DIR,
    DEFAULT_SEED_DIR,
};
use proc_macro::{Delimiter, Group, Ident, Literal, Punct, Spacing, Span, TokenStream, TokenTree};

/// Embeds all `.surql` schema files under a crate-relative directory at compile
/// time.
///
/// # Supported Forms
///
/// - `embed_schema!()` — defaults to `"database/schema"` with `folder = "database"`.
/// - `embed_schema!("database/schema")` — uses default `folder = "database"`.
/// - `embed_schema!("custom/schema", folder = "custom")` — strips `"custom"`
///   from tracking keys.
///
/// Expands to a `&'static [::claret_embed_core::EmbeddedSqlFile]` expression
/// usable in `const`, `static`, and function bodies.
#[proc_macro]
pub fn embed_schema(input: TokenStream) -> TokenStream {
    expand_embed(input, DEFAULT_SCHEMA_DIR, "embed_schema!")
}

/// Embeds all `.surql` seed files under a crate-relative directory at compile
/// time.
///
/// # Supported Forms
///
/// - `embed_seed!()` — defaults to `"database/seed"` with `folder = "database"`.
/// - `embed_seed!("database/seed")` — uses default `folder = "database"`.
/// - `embed_seed!("custom/seed", folder = "custom")` — strips `"custom"` from
///   tracking keys.
///
/// Expands to a `&'static [::claret_embed_core::EmbeddedSqlFile]` expression
/// usable in `const`, `static`, and function bodies.
#[proc_macro]
pub fn embed_seed(input: TokenStream) -> TokenStream {
    expand_embed(input, DEFAULT_SEED_DIR, "embed_seed!")
}

struct MacroArgs {
    rel_dir: String,
    folder: String,
}

fn flatten_invisible_groups(stream: TokenStream, out: &mut Vec<TokenTree>) {
    for tt in stream {
        match tt {
            TokenTree::Group(g) if g.delimiter() == Delimiter::None => {
                flatten_invisible_groups(g.stream(), out);
            }
            other => out.push(other),
        }
    }
}

fn expect_str_literal(tt: &TokenTree, macro_name: &str, role: &str) -> Result<String, (Span, String)> {
    match tt {
        TokenTree::Literal(lit) => {
            let text = lit.to_string();
            parse_rust_str_literal(&text)
                .map_err(|err| (lit.span(), format!("{macro_name}: invalid {role}: {err}")))
        }
        other => Err((
            other.span(),
            format!("{macro_name}: expected a string literal for {role}"),
        )),
    }
}

fn is_punct(tt: &TokenTree, ch: char) -> bool {
    matches!(tt, TokenTree::Punct(p) if p.as_char() == ch && p.spacing() == Spacing::Alone)
}

fn parse_macro_args(
    input: TokenStream,
    default_dir: &str,
    macro_name: &str,
) -> Result<MacroArgs, (Span, String)> {
    let mut tokens = Vec::new();
    flatten_invisible_groups(input, &mut tokens);

    let usage = format!(
        "{macro_name}: expected `(\"path/to/dir\")` or `(\"path/to/dir\", folder = \"database\")`"
    );

    if tokens.is_empty() {
        return Ok(MacroArgs {
            rel_dir: default_dir.to_string(),
            folder: DEFAULT_FOLDER.to_string(),
        });
    }

    let rel_dir = expect_str_literal(&tokens[0], macro_name, "directory path")?;

    match tokens.len() {
        1 => Ok(MacroArgs {
            rel_dir,
            folder: DEFAULT_FOLDER.to_string(),
        }),
        2 if is_punct(&tokens[1], ',') => Ok(MacroArgs {
            rel_dir,
            folder: DEFAULT_FOLDER.to_string(),
        }),
        5 | 6 => {
            if !is_punct(&tokens[1], ',') {
                return Err((tokens[1].span(), format!("{usage}: expected ',' after directory path")));
            }
            match &tokens[2] {
                TokenTree::Ident(id) if id.to_string() == "folder" => {}
                other => {
                    return Err((
                        other.span(),
                        format!("{macro_name}: unknown option `{other}`, only `folder = \"...\"` is supported"),
                    ));
                }
            }
            if !is_punct(&tokens[3], '=') {
                return Err((tokens[3].span(), format!("{usage}: expected '=' after `folder`")));
            }
            let folder = expect_str_literal(&tokens[4], macro_name, "`folder` value")?;
            if tokens.len() == 6 && !is_punct(&tokens[5], ',') {
                return Err((tokens[5].span(), format!("{usage}: unexpected trailing token")));
            }
            Ok(MacroArgs { rel_dir, folder })
        }
        _ => {
            let span = tokens
                .get(1)
                .map(TokenTree::span)
                .unwrap_or_else(Span::call_site);
            Err((span, usage))
        }
    }
}

fn expand_embed(input: TokenStream, default_dir: &str, macro_name: &str) -> TokenStream {
    let args = match parse_macro_args(input, default_dir, macro_name) {
        Ok(args) => args,
        Err((span, msg)) => return compile_error_tokens(span, &msg),
    };

    let manifest_dir = match env::var_os("CARGO_MANIFEST_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => {
            return compile_error_tokens(
                Span::call_site(),
                &format!("{macro_name}: CARGO_MANIFEST_DIR is not set during macro expansion"),
            );
        }
    };

    let entries = match collect_surql_files(&manifest_dir, &args.rel_dir, &args.folder) {
        Ok(entries) => entries,
        Err(err) => {
            return compile_error_tokens(Span::call_site(), &format!("{macro_name}: {err}"));
        }
    };

    emit_embedded_slice(&entries)
}

fn push_path_sep(out: &mut Vec<TokenTree>, span: Span) {
    let mut p1 = Punct::new(':', Spacing::Joint);
    p1.set_span(span);
    let mut p2 = Punct::new(':', Spacing::Alone);
    p2.set_span(span);
    out.push(TokenTree::Punct(p1));
    out.push(TokenTree::Punct(p2));
}

fn ident(name: &str, span: Span) -> TokenTree {
    TokenTree::Ident(Ident::new(name, span))
}

fn punct(ch: char, span: Span) -> TokenTree {
    let mut p = Punct::new(ch, Spacing::Alone);
    p.set_span(span);
    TokenTree::Punct(p)
}

fn str_lit(value: &str, span: Span) -> TokenTree {
    let mut lit = Literal::string(value);
    lit.set_span(span);
    TokenTree::Literal(lit)
}

fn compile_error_tokens(span: Span, message: &str) -> TokenStream {
    let mut tokens = Vec::new();
    push_path_sep(&mut tokens, span);
    tokens.push(ident("core", span));
    push_path_sep(&mut tokens, span);
    tokens.push(ident("compile_error", span));
    tokens.push(punct('!', span));

    let arg: TokenStream = [str_lit(message, span)].into_iter().collect();
    let mut group = Group::new(Delimiter::Parenthesis, arg);
    group.set_span(span);
    tokens.push(TokenTree::Group(group));

    tokens.into_iter().collect()
}

fn push_embedded_sql_file_path(out: &mut Vec<TokenTree>, span: Span) {
    push_path_sep(out, span);
    out.push(ident("claret_embed_core", span));
    push_path_sep(out, span);
    out.push(ident("EmbeddedSqlFile", span));
}

fn emit_entry_tokens(entry: &EmbeddedEntry, span: Span) -> Vec<TokenTree> {
    let abs_str = entry
        .abs_path
        .to_str()
        .expect("collect_surql_files guarantees valid UTF-8 paths");

    let mut fields = Vec::new();
    // key: "...",
    fields.push(ident("key", span));
    fields.push(punct(':', span));
    fields.push(str_lit(&entry.key, span));
    fields.push(punct(',', span));

    // sql: ::core::include_str!("..."),
    fields.push(ident("sql", span));
    fields.push(punct(':', span));
    push_path_sep(&mut fields, span);
    fields.push(ident("core", span));
    push_path_sep(&mut fields, span);
    fields.push(ident("include_str", span));
    fields.push(punct('!', span));
    let include_arg: TokenStream = [str_lit(abs_str, span)].into_iter().collect();
    let mut include_group = Group::new(Delimiter::Parenthesis, include_arg);
    include_group.set_span(span);
    fields.push(TokenTree::Group(include_group));
    fields.push(punct(',', span));

    let mut struct_expr = Vec::new();
    push_embedded_sql_file_path(&mut struct_expr, span);
    let mut brace = Group::new(Delimiter::Brace, fields.into_iter().collect());
    brace.set_span(span);
    struct_expr.push(TokenTree::Group(brace));
    struct_expr
}

fn emit_embedded_slice(entries: &[EmbeddedEntry]) -> TokenStream {
    let span = Span::call_site();

    let mut array_elems = Vec::new();
    for entry in entries {
        array_elems.extend(emit_entry_tokens(entry, span));
        array_elems.push(punct(',', span));
    }

    // Type annotation: &[::claret_embed_core::EmbeddedSqlFile]
    let mut elem_ty = Vec::new();
    push_embedded_sql_file_path(&mut elem_ty, span);
    let mut ty_bracket = Group::new(Delimiter::Bracket, elem_ty.into_iter().collect());
    ty_bracket.set_span(span);

    // Block body:
    // {
    //     const __CLARET_EMBEDDED: &[::claret_embed_core::EmbeddedSqlFile] = &[ ... ];
    //     __CLARET_EMBEDDED
    // }
    let mut body = Vec::new();
    body.push(ident("const", span));
    body.push(ident("__CLARET_EMBEDDED", span));
    body.push(punct(':', span));
    body.push(punct('&', span));
    body.push(TokenTree::Group(ty_bracket));
    body.push(punct('=', span));
    body.push(punct('&', span));
    let mut elem_bracket = Group::new(Delimiter::Bracket, array_elems.into_iter().collect());
    elem_bracket.set_span(span);
    body.push(TokenTree::Group(elem_bracket));
    body.push(punct(';', span));
    body.push(ident("__CLARET_EMBEDDED", span));

    let mut block = Group::new(Delimiter::Brace, body.into_iter().collect());
    block.set_span(span);

    [TokenTree::Group(block)].into_iter().collect()
}
