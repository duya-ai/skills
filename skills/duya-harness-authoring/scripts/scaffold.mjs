#!/usr/bin/env node
/**
 * Scaffolds a standalone Duya Harness project outside the duya repository.
 *
 * Usage:
 *   node scripts/scaffold.mjs <target-dir> [options]
 *
 * Options:
 *   --name <Display Name>      Human-readable name (default: title case of target basename)
 *   --id <plugin-id>           Plugin id (default: local.<harness>)
 *   --harness <harness-name>   Registered Kernel harness name (default: kebab-case target basename)
 *   --protocol <protocol-id>   Agent protocol id (default: <plugin-id>/v1)
 *   --description <text>       Manifest description
 */
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SKILL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATE_DIR = path.join(SKILL_ROOT, "assets", "harness-template");
const PLACEHOLDERS = ["__PLUGIN_ID__", "__HARNESS_NAME__", "__DISPLAY_NAME__", "__PROTOCOL_ID__", "__DESCRIPTION__", "__PACKAGE_NAME__"];

function fail(message) {
  process.stderr.write(`error: ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--name" || token === "--id" || token === "--harness" || token === "--protocol" || token === "--description") {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) fail(`Missing value for ${token}`);
      options[token.slice(2)] = value;
    } else if (token === "--help" || token === "-h") {
      process.stdout.write(
        "Usage: node scripts/scaffold.mjs <target-dir> [--name <display>] [--id <plugin-id>] [--harness <harness-name>] [--protocol <protocol-id>] [--description <text>]\n",
      );
      process.exit(0);
    } else if (token.startsWith("--")) {
      fail(`Unknown option: ${token}`);
    } else {
      positional.push(token);
    }
  }
  const targetArg = positional[0];
  if (!targetArg || positional.length > 1) fail("Provide exactly one target directory.");
  return { targetArg, options };
}

function titleCase(value) {
  return value
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map(part => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

function sanitizePackageName(value) {
  const name = value.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return name || "duya-harness";
}

async function assertEmptyOrMissing(target) {
  try {
    const info = await stat(target);
    if (!info.isDirectory()) fail(`Target exists and is not a directory: ${target}`);
    const entries = await readdir(target);
    if (entries.length > 0) fail(`Target directory is not empty: ${target}`);
  } catch (error) {
    if (error && error.code === "ENOENT") return;
    throw error;
  }
}

async function collectFiles(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await collectFiles(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

const { targetArg, options } = parseArgs(process.argv.slice(2));
const target = path.resolve(process.cwd(), targetArg);
if (target === TEMPLATE_DIR || target.startsWith(`${TEMPLATE_DIR}${path.sep}`)) {
  fail("Target must be outside the skill template directory.");
}
await assertEmptyOrMissing(target);

const baseName = path.basename(target);
const harness = options.harness
  ?? (baseName.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "myagent");
if (!/^[a-z0-9][a-z0-9-]*$/.test(harness)) {
  fail("--harness must be lowercase kebab-case (letters, digits, hyphens).");
}
const pluginId = options.id ?? `local.${harness.replace(/-/g, "")}`;
if (!/^[A-Za-z0-9._-]+$/.test(pluginId)) {
  fail("--id may contain letters, digits, dots, underscores, and hyphens.");
}
const displayName = options.name ?? titleCase(baseName);
const protocolId = options.protocol ?? `${pluginId}/v1`;
const description = options.description ?? `${displayName} — a standalone Duya Kernel Harness`;
const packageName = sanitizePackageName(baseName);

const replacements = {
  __PLUGIN_ID__: pluginId,
  __HARNESS_NAME__: harness,
  __DISPLAY_NAME__: displayName,
  __PROTOCOL_ID__: protocolId,
  __DESCRIPTION__: description,
  __PACKAGE_NAME__: packageName,
};
// In JSON and TS files the placeholders sit inside double-quoted literals, so
// the value must be escaped for a JSON/TS string body (quotes, backslashes,
// newlines, ...). Markdown files take the raw value.
const jsonReplacements = Object.fromEntries(
  Object.entries(replacements).map(([token, value]) => [token, JSON.stringify(value).slice(1, -1)]),
);

await mkdir(target, { recursive: true });

const templateFiles = await collectFiles(TEMPLATE_DIR);
for (const source of templateFiles) {
  const relative = path.relative(TEMPLATE_DIR, source);
  const destination = path.join(target, relative);
  await mkdir(path.dirname(destination), { recursive: true });
  let content = await readFile(source, "utf8");
  const active = /\.(json|ts|tsx|mjs|js)$/i.test(destination) ? jsonReplacements : replacements;
  for (const [token, value] of Object.entries(active)) {
    content = content.split(token).join(value);
  }
  if (/__[A-Z][A-Z_]*__/.test(content)) {
    fail(`Unresolved placeholder left in ${relative}. Inspect the template before scaffolding.`);
  }
  await writeFile(destination, content, "utf8");
}

process.stdout.write(
  [
    `Created ${displayName} in ${target}`,
    `  plugin id:   ${pluginId}`,
    `  harness:     ${harness}`,
    `  protocol:    ${protocolId}`,
    "",
    "Next:",
    `  cd ${path.relative(process.cwd(), target) || "."}`,
    "  npm install",
    "  npm run typecheck",
    "  npm run build",
    "  See README.md for the standalone CLI wrapper and explicit trust step.",
    `  duya_cli tui --harness ${harness} --cwd /path/to/scratch-workspace`,
    "",
  ].join("\n"),
);
