#!/usr/bin/env node
// PostToolUse hook: type-checks the web workspace after Claude edits
// a .ts/.tsx file under web/src. Reports errors; never fixes them.
//
// Exit codes:
//   0 - validation passed, or the file is out of scope
//   1 - infrastructure error (bad input, npm/tsc could not run, timeout)
//   2 - TypeScript errors found (details on stderr, shown to Claude)

import { spawnSync } from "node:child_process";
import path from "node:path";

const TAG = "[validate-code]";
// Must stay below the hook "timeout" (120 s) in .claude/settings.json.
const TSC_TIMEOUT_MS = 90_000;
const isWindows = process.platform === "win32";

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", reject);
  });
}

function infraError(message) {
  process.stderr.write(`${TAG} INFRA ERROR: ${message}\n`);
  process.exit(1);
}

// True when filePath is a .ts/.tsx file inside <root>/web/src.
function isInScope(root, filePath) {
  const rel = path.relative(root, path.resolve(root, filePath)).split(path.sep).join("/");
  const normalized = isWindows ? rel.toLowerCase() : rel;
  return normalized.startsWith("web/src/") && /\.tsx?$/i.test(normalized);
}

async function main() {
  let event;
  try {
    event = JSON.parse(await readStdin());
  } catch (err) {
    infraError(`could not parse hook input from stdin: ${err.message}`);
  }

  const filePath = event?.tool_input?.file_path;
  if (typeof filePath !== "string" || filePath.length === 0) {
    process.exit(0); // Nothing to validate.
  }

  const root = process.env.CLAUDE_PROJECT_DIR || event.cwd || process.cwd();
  if (!isInScope(root, filePath)) {
    process.exit(0);
  }

  // A single command string with shell: true works on both platforms
  // (npm is npm.cmd on Windows). No user input is interpolated.
  const result = spawnSync("npm exec -w web -- tsc --noEmit", {
    cwd: root,
    shell: true,
    encoding: "utf8",
    timeout: TSC_TIMEOUT_MS,
    windowsHide: true,
  });

  if (result.error) {
    const reason =
      result.error.code === "ETIMEDOUT"
        ? `tsc timed out after ${TSC_TIMEOUT_MS / 1000}s`
        : `could not run tsc: ${result.error.message}`;
    infraError(reason);
  }
  if (result.signal) {
    infraError(`tsc was terminated by signal ${result.signal}`);
  }

  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();

  if (result.status === 0) {
    process.stdout.write(`${TAG} PASSED: TypeScript check OK after editing ${filePath}\n`);
    process.exit(0);
  }

  if (/error TS\d+/.test(output)) {
    process.stderr.write(
      `${TAG} FAILED: TypeScript errors in web after editing ${filePath}\n` +
        `Do not ignore these errors.\n\n${output}\n`
    );
    process.exit(2);
  }

  infraError(`tsc exited with code ${result.status} without TypeScript diagnostics:\n${output}`);
}

main().catch((err) => infraError(err?.stack || String(err)));
