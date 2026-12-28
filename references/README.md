# Comparison projects

Claret builds and runs independently of these projects. The [test plan](../PLAN.md) uses them to describe behaviour to compare.

| Project | Revision | Scope |
| --- | --- | --- |
| [Surqlize](https://github.com/surrealdb/surqlize/tree/27e080f61c70498c289d5d3a371788620f2ece16) | Upstream base `27e080f61c70` | ORM, schema and query behaviour |
| [SurrealKit](https://github.com/surrealdb/surrealkit/tree/606b3a029a55addbf425b9fe02ea8531357b5ff9) | `606b3a029a55` | CLI, migrations and schema tooling |

Some planned tests refer to a local Surqlize Effect fork at `fd11d7bcb14d`. That revision and its archives are outside this repository. The upstream base may differ. Paths beginning with `references/surqlize/` and `references/surrealkit/` describe optional local checkouts.
