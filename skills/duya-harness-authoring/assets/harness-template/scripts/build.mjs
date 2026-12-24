#!/usr/bin/env node
/**
 * Builds the self-contained Harness artifact directory (`artifact/`).
 *
 * The artifact is what gets copied into the user's Duya plugin directory, so it
 * must contain only regular files and must resolve every import on its own:
 * bundling the SDK removes any need for `node_modules` inside the artifact.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { validateArtifact } from "./validate.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const artifact = path.join(root, "artifact");

await rm(artifact, { recursive: true, force: true });
await mkdir(artifact, { recursive: true });

for (const [entry, output] of [
  ["src/harness.ts", "harness.mjs"],
  ["src/tui.ts", "tui.mjs"],
]) {
  await build({
    entryPoints: [path.join(root, entry)],
    outfile: path.join(artifact, output),
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    legalComments: "none",
  });
}

await writeFile(
  path.join(artifact, "duya-plugin.json"),
  await readFile(path.join(root, "duya-plugin.json")),
);

const result = validateArtifact(artifact);
for (const warning of result.warnings) process.stderr.write(`warning: ${warning}\n`);
if (!result.ok) {
  for (const error of result.errors) process.stderr.write(`error: ${error}\n`);
  process.exit(1);
}
process.stdout.write(
  `Built ${result.harnessName} (${result.id}) into ${path.relative(root, artifact)}: ${result.files} files, ${result.bytes} bytes.\n`,
);
