#!/usr/bin/env node
/**
 * Validates an unpacked Harness artifact against the constraints the Duya CLI
 * and Desktop enforce before trusting a local Harness. No npm dependencies, so
 * it also runs inside a freshly scaffolded project before `npm install`.
 *
 * Usage: node scripts/validate.mjs [artifact-dir]
 */
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MAX_BYTES = 128 * 1024 * 1024;
const MAX_ENTRIES = 4096;
const MAX_DEPTH = 32;
const TRUST_TIERS = ["in-process-trusted", "kernel-provider"];

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function resolveInside(root, relativePath) {
  if (typeof relativePath !== "string" || !relativePath || relativePath.includes("\0")) return null;
  if (path.isAbsolute(relativePath)) return null;
  const candidate = path.resolve(root, relativePath);
  const rel = path.relative(root, candidate);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  try {
    return lstatSync(candidate).isFile() ? candidate : null;
  } catch {
    return null;
  }
}

export function validateArtifact(directory) {
  const root = path.resolve(directory);
  const errors = [];
  const warnings = [];
  const result = { ok: false, errors, warnings, id: null, harnessName: null, trustTier: null, files: 0, bytes: 0 };

  if (!existsSync(root) || !statSync(root).isDirectory()) {
    errors.push(`Artifact directory does not exist: ${root}`);
    return result;
  }

  let entries = 0;
  let bytes = 0;
  const fileNames = [];
  const walk = (dir, depth) => {
    if (depth > MAX_DEPTH) {
      errors.push("Artifact directory is nested too deeply.");
      return;
    }
    for (const name of readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      entries += 1;
      if (entries > MAX_ENTRIES) {
        errors.push(`Artifact has more than ${MAX_ENTRIES} entries.`);
        return;
      }
      const stat = lstatSync(full);
      if (stat.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!stat.isFile()) {
        errors.push(`Artifact accepts only regular files and directories: ${path.relative(root, full)}`);
        continue;
      }
      bytes += stat.size;
      if (bytes > MAX_BYTES) {
        errors.push(`Artifact exceeds ${MAX_BYTES} bytes.`);
        return;
      }
      fileNames.push(path.relative(root, full));
    }
  };
  walk(root, 0);
  result.files = fileNames.length;
  result.bytes = bytes;

  if (fileNames.some(name => name.split(path.sep).includes("node_modules"))) {
    warnings.push("Artifact contains node_modules. Bundle dependencies into the entry instead; the installer copies every file and the size limit is 128 MiB.");
  }

  const manifestPath = path.join(root, "duya-plugin.json");
  if (!existsSync(manifestPath)) {
    errors.push("Artifact is missing duya-plugin.json at its root.");
    return result;
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    errors.push(`duya-plugin.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    return result;
  }
  if (!isRecord(manifest)) {
    errors.push("duya-plugin.json must be a JSON object.");
    return result;
  }
  if (manifest.schemaVersion !== 1) errors.push("schemaVersion must be 1.");
  if (typeof manifest.id !== "string" || !manifest.id.trim()) errors.push("id is required.");
  if (typeof manifest.version !== "string" || !manifest.version.trim()) errors.push("version is required.");
  if (typeof manifest.name !== "string" || !manifest.name.trim()) warnings.push("name is recommended so Duya can display the plug-in.");
  result.id = typeof manifest.id === "string" ? manifest.id : null;

  const agent = isRecord(manifest.agent) ? manifest.agent : null;
  if (!agent) {
    errors.push("agent is required for a runnable Harness artifact.");
    return result;
  }
  if (typeof agent.name !== "string" || !agent.name.trim()) errors.push("agent.name is required.");
  if (typeof agent.version !== "string" || !agent.version.trim()) errors.push("agent.version is required.");
  const harnessName = typeof agent.harnessName === "string" && agent.harnessName.trim()
    ? agent.harnessName
    : typeof agent.name === "string" ? agent.name : null;
  result.harnessName = harnessName;

  const providesTrust = Array.isArray(manifest.contracts?.provides)
    ? manifest.contracts.provides
        .filter(item => isRecord(item) && item.kind === "harness" && TRUST_TIERS.includes(item.trustTier))
        .map(item => item.trustTier)
    : [];
  const trustTier = typeof agent.trustTier === "string" && TRUST_TIERS.includes(agent.trustTier)
    ? agent.trustTier
    : providesTrust[0] ?? null;
  result.trustTier = trustTier ?? (typeof agent.trustTier === "string" ? agent.trustTier : null);
  if (!trustTier) {
    errors.push("agent.trustTier must be \"in-process-trusted\" (or a provided harness contract must declare kernel-provider).");
  }

  const entrypoint = isRecord(agent.entrypoint) ? agent.entrypoint : null;
  if (!entrypoint) {
    errors.push("agent.entrypoint is required.");
  } else {
    if (entrypoint.program !== "node") {
      errors.push("Local Harness installation requires agent.entrypoint.program to be \"node\".");
    }
    if (!Array.isArray(entrypoint.args) || typeof entrypoint.args[0] !== "string") {
      errors.push("agent.entrypoint.args[0] must be the Harness entry file.");
    } else if (!resolveInside(root, entrypoint.args[0])) {
      errors.push(`agent.entrypoint.args[0] must resolve to a regular file inside the artifact: ${entrypoint.args[0]}`);
    }
    if (Array.isArray(entrypoint.args) && entrypoint.args.some(arg => typeof arg !== "string")) {
      errors.push("agent.entrypoint.args must contain only strings.");
    }
  }

  const protocol = isRecord(agent.protocol) ? agent.protocol : null;
  if (!protocol || typeof protocol.id !== "string" || !protocol.id.trim()) {
    errors.push("agent.protocol.id is required.");
  }
  if (protocol?.traits !== undefined) {
    if (!Array.isArray(protocol.traits) || protocol.traits.some(item => typeof item !== "string" || !item.trim())) {
      errors.push("agent.protocol.traits must be an array of non-empty strings.");
    }
  }

  if (agent.requires !== undefined) {
    const requires = isRecord(agent.requires) ? agent.requires : {};
    if (requires.models !== undefined && (!Array.isArray(requires.models) || requires.models.some(item => typeof item !== "string"))) {
      errors.push("agent.requires.models must be an array of profile ids or [\"*\"].");
    }
    if (requires.resources !== undefined) {
      if (!Array.isArray(requires.resources)) {
        errors.push("agent.requires.resources must be an array.");
      } else {
        for (const [index, resource] of requires.resources.entries()) {
          if (!isRecord(resource) || typeof resource.resource !== "string" || !resource.resource.startsWith("/")) {
            errors.push(`agent.requires.resources[${index}].resource must be an absolute resource path.`);
            continue;
          }
          if (!Array.isArray(resource.actions) || resource.actions.length === 0 || resource.actions.some(action => typeof action !== "string" || !action.trim())) {
            errors.push(`agent.requires.resources[${index}].actions must be a non-empty string array.`);
          }
        }
      }
    }
  }

  const contributes = isRecord(manifest.contributes) ? manifest.contributes : {};
  const tui = contributes.tui;
  if (tui !== undefined) {
    if (!isRecord(tui) || typeof tui.entry !== "string" || !resolveInside(root, tui.entry)) {
      errors.push("contributes.tui.entry must resolve to a regular file inside the artifact.");
    } else if ((tui.trustTier ?? "in-process-trusted") !== "in-process-trusted") {
      errors.push("contributes.tui.trustTier must be in-process-trusted for TUI loading.");
    }
  } else if (protocol && Array.isArray(protocol.traits) && protocol.traits.includes("duya.conversation/v1")) {
    warnings.push("No contributes.tui entry: `duya tui --harness` has no composer input unless a TUI extension registers one for this protocol.");
  }
  if (contributes.workerHarnesses !== undefined) {
    if (!Array.isArray(contributes.workerHarnesses) || contributes.workerHarnesses.length > 32) {
      errors.push("contributes.workerHarnesses must be an array of at most 32 entries.");
    } else {
      for (const [index, worker] of contributes.workerHarnesses.entries()) {
        if (!isRecord(worker) || typeof worker.name !== "string" || typeof worker.entry !== "string" || !worker.entry.startsWith("./") || !resolveInside(root, worker.entry)) {
          errors.push(`contributes.workerHarnesses[${index}] needs a name and a contained ./entry file.`);
        }
      }
    }
  }

  result.ok = errors.length === 0;
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const target = process.argv[2] ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "artifact");
  const result = validateArtifact(target);
  for (const warning of result.warnings) process.stderr.write(`warning: ${warning}\n`);
  for (const error of result.errors) process.stderr.write(`error: ${error}\n`);
  if (!result.ok) process.exit(1);
  process.stdout.write(
    `Valid Harness artifact: ${result.id} (harness "${result.harnessName}", ${result.trustTier}), ${result.files} files, ${result.bytes} bytes.\n`,
  );
}
