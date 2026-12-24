# __DISPLAY_NAME__

A Duya Kernel Harness built with the public `@duya-ai/harness-sdk`.

## Build and load

Use the separate Duya CLI/TUI archive on a supported platform, with an isolated
test data directory and explicit approval before trusting a package. The
published v0.1.0-preview.1 Desktop GUI does not import external Harness
artifacts. If on that release, follow the [version-specific wrapper](https://github.com/duya-ai/skills/blob/main/skills/duya-harness-authoring/references/packaging-and-verification.md)
rather than assuming the Desktop launcher on PATH is the CLI. The following
commands use that explicit wrapper.


```sh
npm install
npm run typecheck
npm run build
duya_cli plugin install-local ./artifact --trust
duya_cli agent list
duya_cli tui --harness __HARNESS_NAME__ --cwd /path/to/workspace
```

`artifact/` is the only directory to install: it contains the bundled
`harness.mjs`, `tui.mjs`, and `duya-plugin.json`, so it has no runtime
dependencies and no `node_modules`.

## Where to edit

| File | Purpose |
| --- | --- |
| `duya-plugin.json` | Plugin id, Harness name, protocol, traits, requested grants, TUI contribution |
| `src/harness.ts` | Durable actor loop: bootstrap, receive, model call, commit, park |
| `src/tui.ts` | Composer encoding for `duya_cli tui --harness __HARNESS_NAME__` |
| `src/constants.ts` | Protocol id and trait list shared by the Harness and TUI module |
| `scripts/build.mjs` | Bundles entries into `artifact/` and validates the result |

Add capabilities to `agent.requires` only when the Harness actually calls them.
CLI sessions derive grants from this manifest; `/fs` is allowed by default,
other resources follow the client permission mode unless narrowed to `ask` or
`deny` by the manifest.

For the full architecture, manifest fields, SDK contract, traits, and
troubleshooting, use the `duya-harness-authoring` skill references.
