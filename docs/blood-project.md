# A native Blood project

Build the CLI from this checkout using Blood 0.0.28. With the executable on PATH,
run this in an empty package directory two levels below the workspace root.

```sh
claret init --blood demo.db
```

The default library is `../../vendor/claret/lib`. Pass `--claret-path <relative path>`
for a different layout. Register the package and library in workspace.blood and
add path dependencies on demo.db and claret to the consuming app. Use the capabilities
shown in the generated manifest and refresh the workspace lock. The CLI never edits
the parent workspace or opens a connection during init or generation.

## First use

The schema starts with one schemafull table. Review and apply its definitions
before executing queries. With an open session and request options, a caller can
build and run native typed operations directly in the app.

```blood
let schema = demo.db.orm()?
let create = demo.db.ExampleClient.create(demo.db.ExampleCreate { label: "hello" })
let saved = create.run_validated(schema, mut session, .Some(true), options)?
let rows = demo.db.ExampleClient.select()
    .where(demo.db.ExampleTable.label().eq("hello")).limit(1)
    .fetch_all(mut session, options)?
```

The caller owns capabilities, credentials, session lifetime and error handling.
Resolve uncertain writes before retrying. Table clients export select, by_id,
create, update and delete. Relation tables offer relate with typed endpoint
references. The model and client names are derived from table identifiers.

## Changes

1. Edit the DDL in database/schema. Preserve the name line in package.blood.
2. Run `claret check database/schema/v1.surql` and `claret generate`. Only
   models_generated.blood and queries_generated.blood are generator-owned.
   The latter embeds optional database/queries/*.surql as private sql_<stem>()
   strings. Keep fragments and bindings in separate files. Generation does
   not infer a result type from arbitrary queries.
3. For the initial rollout use
   `claret rollout plan --name initial --before database/baselines/empty.surql`.
   Review database/rollouts/initial.manifest.json. Keep reviewed manifests
   immutable and preserve a before-snapshot for the next change.
4. In a disposable development database with operator credentials, run
   `claret setup` once, then `claret rollout start initial`, `claret status`,
   `claret rollout complete initial` and `claret sync --dry-run`.
   Check status before resuming an interrupted operation.

Automation can use `claret --json generate --check` for a read-only check.
Stale output returns nonzero. The normal init and typegen commands retain
their previous defaults.

## Project agent skills

`claret init` and `claret init --blood demo.db` detect project markers at the
nearest Blood workspace or Git root. In a standalone folder only that folder
is eligible. An unmarked project receives no skill. Pass `--no-skills`
to suppress detection. Run `claret --json skills install` from an existing
project to install or refresh without initializing the schema again.

- AGENTS.md, GEMINI.md, opencode.json[c], .codex, .gemini, .opencode or
  .agents select **.agents/skills/claret/SKILL.md**. That one file is shared
  by [Codex](https://developers.openai.com/codex/skills/),
  [Gemini CLI](https://geminicli.com/docs/cli/using-agent-skills/) and
  [OpenCode](https://opencode.ai/docs/skills/).
- CLAUDE.md or .claude selects **.claude/skills/claret/SKILL.md** for
  [Claude Code](https://code.claude.com/docs/en/skills).

The native executable contains [the entire skill](../lib/agent_skill_text.blood).
The usual CLI build and release artifact include it without a companion file
or a download. A developer still needs the Claret library to compile a consumer.
Refresh checks the previous content digest and preserves edits. Inspect the
reported paths and reconcile preserved local guidance manually. Installation
skips the home directory, unsafe symlinks and missing HOME. It never changes
agent settings. Restart the project agent or reload skills if needed.
