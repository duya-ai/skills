# Duya Skills

Official [Agent Skills](https://agentskills.io/) for working with Duya. Each skill
is a self-contained directory with its own `SKILL.md`.

| Skill | What it does |
| --- | --- |
| [duya-harness-authoring](skills/duya-harness-authoring/) | Scaffold, build, validate, and troubleshoot a standalone Duya Kernel Harness. [Read the skill](skills/duya-harness-authoring/SKILL.md). |

## Use one skill

Clone the collection, then point a compatible coding agent at the individual
`SKILL.md` file. Alternatively, copy only that skill folder into the directory
your agent documents for local skills. Keep the folder name and its contents
together; do not clone the whole collection into a single-skill folder.

```bash
git clone https://github.com/duya-ai/skills.git duya-skills
# With the clone open as your workspace, point the agent at:
# duya-skills/skills/duya-harness-authoring/SKILL.md
```

For example, to copy just the Harness authoring skill into Claude Code's local
skills directory from the same shell:

```bash
(
  set -eu
  src="./duya-skills/skills/duya-harness-authoring"
  dst="$HOME/.claude/skills/duya-harness-authoring"
  test -f "$src/SKILL.md"
  if [ -e "$dst" ] || [ -L "$dst" ]; then
    printf 'Destination already exists: %s\n' "$dst" >&2
    exit 1
  fi
  mkdir -p "$(dirname "$dst")"
  cp -R "$src" "$dst"
)
```

Use a different destination for other coding agents. If you previously cloned
this repository into a single-skill folder, back it up or move it first; then
copy the nested skill without overwriting a local installation.

This installs **authoring instructions in a coding agent**, not a Harness or
skill in Duya itself. [The skill's guide](skills/duya-harness-authoring/README.md)
covers scaffolding and building a separate Harness artifact to use with Duya.

## License

[MIT](LICENSE)
