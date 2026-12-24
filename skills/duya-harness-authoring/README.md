# duya-harness-authoring

An Agent Skill for building, validating, installing, and debugging standalone **Duya Kernel Harnesses** (Agent plugins) outside the `duya` repository, using the public `@duya-ai/harness-sdk` and `@duya-ai/protocol` packages.

Give this skill to your coding agent (Claude Code, WorkBuddy, Codex, Cursor, …) and ask it to build a custom agent for you — the skill contains the architecture notes, manifest reference, durable-loop rules, a working template, a scaffold script, and an artifact validator.

## Use this skill in a coding agent

Follow the [repository instructions](https://github.com/duya-ai/skills#use-one-skill) to copy only
`duya-harness-authoring/`, or point your agent at [`SKILL.md`](SKILL.md) in this
folder. Keep `assets/`, `references/`, and `scripts/` beside it.

The published Duya Desktop v0.1.0-preview.1 Coding can read a personal Skill
from ~/.agents/skills/duya-harness-authoring in a new session; it cannot install the generated external Harness into the Desktop. On macOS/Linux
use the separately downloaded CLI archive, not the Desktop launcher; see the
[release-specific wrapper](references/packaging-and-verification.md). Windows
preview cannot run the Kernel.

Then ask your agent:

> 用 duya-harness-authoring 这个 skill，帮我创建一个 <做什么的> Harness，项目目录是 <dir>。

or in English:

> Use the duya-harness-authoring skill to build me a Harness that <does something>.

## Requirements

- Node.js 22+
- Duya CLI `0.1.0`+ (`duya` on `PATH`) for `plugin install-local`, `agent list`, and `tui`
- Network access for `npm install` (`@duya-ai/harness-sdk`, `@duya-ai/protocol`, `esbuild`, `typescript`)

The skill was validated against `@duya-ai/harness-sdk@0.1.0` and Duya CLI `0.1.0`.

## What's inside

| Path | Purpose |
| --- | --- |
| `SKILL.md` | Entry point: workflow, contract decisions, pitfalls |
| `references/architecture.md` | Kernel / Host / Harness boundaries, actor model, grants |
| `references/manifest.md` | Every `duya-plugin.json` field, trust rules, plugin config |
| `references/harness-sdk.md` | Published SDK API, durable loop, resources, errors, traps |
| `references/model-and-traits.md` | Model `complete` contract, conversation traits, TUI/Desktop integration |
| `references/packaging-and-verification.md` | Artifact rules, install commands, run modes, troubleshooting |
| `references/patterns.md` | Tools/approvals, child agents/contracts, durable history |
| `scripts/scaffold.mjs` | Generates a starter Harness project |
| `assets/harness-template/` | Template sources: durable loop, TUI composer, build/validate scripts |

## Quick manual smoke test

Set up the separate CLI wrapper as described above. Run from the folder containing this skill's `SKILL.md`. The Node command
scaffolds into a fresh temporary project; the subsequent Duya commands install
the generated Harness artifact, not this authoring skill.

```bash
project="$(mktemp -d)/my-harness"
node scripts/scaffold.mjs "$project" --name "My Agent" --harness my-agent
cd "$project"
npm install && npm run typecheck && npm run build
duya_cli plugin install-local ./artifact --trust
duya_cli agent list
duya_cli tui --harness my-agent --cwd /path/to/workspace
```

## Notes

- Local installation is trust-gated (`--trust`); the artifact is copied into `<dataDir>/plugins/local-harness-<sha256(id)>`.
- `DUYA_DATA_DIR` (default `~/.duya`) isolates test installs from your real data.
- The skill's own scripts write only plain text files into the target project directory; no network calls happen until you run `npm install` or a `duya` command.

## License

MIT
