# duya-harness-authoring

An Agent Skill for building, validating, installing, and debugging standalone **Duya Kernel Harnesses** (Agent plugins) outside the `duya` repository, using the public `@duya-ai/harness-sdk` and `@duya-ai/protocol` packages.

Give this skill to your coding agent (Claude Code, WorkBuddy, Codex, Cursor, …) and ask it to build a custom agent for you — the skill contains the architecture notes, manifest reference, durable-loop rules, a working template, a scaffold script, and an artifact validator.

## Install

Clone the repository into your agent's skills directory, or anywhere and point the agent at `SKILL.md`:

```bash
# WorkBuddy
git clone https://github.com/duya-ai/duya-harness-authoring ~/.workbuddy/skills/duya-harness-authoring

# Claude Code
git clone https://github.com/duya-ai/duya-harness-authoring ~/.claude/skills/duya-harness-authoring

# Any other agent: clone anywhere and reference the folder
git clone https://github.com/duya-ai/duya-harness-authoring
```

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

```bash
node scripts/scaffold.mjs /tmp/my-harness --name "My Agent" --harness my-agent
cd /tmp/my-harness
npm install && npm run typecheck && npm run build
duya plugin install-local ./artifact --trust
duya agent list
duya tui --harness my-agent --cwd /path/to/workspace
```

## Notes

- Local installation is trust-gated (`--trust`); the artifact is copied into `<dataDir>/plugins/local-harness-<sha256(id)>`.
- `DUYA_DATA_DIR` (default `~/.duya`) isolates test installs from your real data.
- The skill's own scripts write only plain text files into the target project directory; no network calls happen until you run `npm install` or a `duya` command.

## License

MIT
