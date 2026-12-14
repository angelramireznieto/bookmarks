# Module 04 — Hooks: automatic TypeScript validation

## Objective
Validate that a `PostToolUse` hook automatically type-checks the `web` workspace whenever Claude
edits frontend code, and that it reports TypeScript errors back to Claude without fixing them.

## Claude Code execution lifecycle
Claude decides on a tool call → the tool runs (e.g. `Edit` writes the file) → `PostToolUse` hooks
matching that tool run → their result is returned to Claude → Claude continues and reports.
Hooks are executed by the harness, not by the model, so they run every time without being asked.

## PostToolUse event and Edit/Write matcher
`PostToolUse` fires **after** a tool has completed. The matcher `Edit|Write` restricts the hook to
file-editing tools. `PostToolUse` detects and reports problems, but it **does not prevent or
revert** an edit that has already happened; the file stays modified until something changes it back.

## Hooks configuration in settings.json
`.claude/settings.json` registers one command hook:

- Event: `PostToolUse`, matcher: `Edit|Write`
- Command: `node "$CLAUDE_PROJECT_DIR/.claude/hooks/validate-code.mjs"`
- Timeout: 120 s

## Validation script responsibilities
`.claude/hooks/validate-code.mjs`:

- Reads the hook event and extracts `tool_input.file_path`.
- Skips files outside its scope.
- Runs `npm exec -w web -- tsc --noEmit` from the project root.
- Classifies the result and reports it. It never edits files or fixes errors.

## JSON input through stdin
Claude Code sends the event as JSON on stdin. The script parses it, reads `tool_input.file_path`,
and resolves the project root from `CLAUDE_PROJECT_DIR`, then `cwd` from the event, then
`process.cwd()`. If stdin is not valid JSON, that is an infrastructure error.

## File scope and execution constraints
- Only `.ts`/`.tsx` files under `web/src/` are validated; anything else exits 0 immediately.
- The check covers the whole `web` workspace (`tsc --noEmit`), not only the edited file.
- `tsc` has an internal 90 s timeout, kept below the 120 s hook timeout.
- No user input is interpolated into the command.

## Exit codes 0, 1 and 2
| Code | Meaning | Effect |
|------|---------|--------|
| 0 | Passed, or file out of scope | Edit proceeds normally |
| 1 | Infrastructure error (bad input, tsc could not run, timeout, signal) | Non-blocking error |
| 2 | TypeScript errors found | stderr is fed back to Claude as a blocking error |

## Windows and macOS compatibility design
- A single command string with `shell: true`, so `npm` resolves to `npm.cmd` on Windows.
- Paths are normalized with `path.relative` and `/` separators; on Windows the comparison is
  case-insensitive.
- `windowsHide: true` avoids console windows; the hook command quotes `$CLAUDE_PROJECT_DIR`
  because the project path contains spaces.

## Execution flow
```mermaid
flowchart TD
    A[Claude calls Edit on web/src/search.ts] --> B[Edit writes the file]
    B --> C{PostToolUse matcher Edit or Write?}
    C -- no --> Z[No hook]
    C -- yes --> D[validate-code.mjs reads JSON from stdin]
    D --> E{.ts/.tsx under web/src?}
    E -- no --> F[exit 0]
    E -- yes --> G[npm exec -w web -- tsc --noEmit]
    G --> H{Result}
    H -- tsc passes --> F
    H -- TS errors --> I[exit 2 + diagnostics on stderr]
    H -- cannot run / timeout --> J[exit 1 infra error]
    I --> K[Claude receives blocking error]
    F --> L[Claude sees normal Edit result]
    K --> M[Claude reports result to the user]
    L --> M
```

## Controlled TypeScript error introduced
Before the exercise, an initial TypeScript validation finished with **exit code 0**.
Using only `Edit`, line 20 of `web/src/search.ts` was changed from
`const url = foldAscii(bookmark.url);` to `const url: number = foldAscii(bookmark.url);`.

## Actual automatic Hook execution
No TypeScript or validation command was run manually. The hook ran automatically after `Edit`
and returned:

```
[validate-code] FAILED: TypeScript errors in web after editing .../web/src/search.ts
Do not ignore these errors.

src/search.ts(20,9): error TS2322: Type 'string' is not assignable to type 'number'.
src/search.ts(25,42): error TS2339: Property 'includes' does not exist on type 'number'.
```

The edit itself remained applied; the hook only reported the problem.

## Detected errors TS2322 and TS2339
- **TS2322** (line 20): the direct error — `foldAscii` returns `string`, not `number`.
- **TS2339** (line 25): a consequence — `url.includes(...)` does not exist on `number`.

## Application code restoration
The original line was restored with `Edit`. No hook error was reported after the restoration.
The successful automatic validation produced **no explicit message** visible to Claude, only the
normal Edit result; the absence of an error alone was not treated as proof. The final state was
confirmed by an **independent TypeScript validation, exit code 0**. No application code changes remain.

## Lessons learned and limitations
- Hooks give deterministic feedback on every edit, independent of the model remembering to check.
- Exit code 2 is what makes errors reach Claude; exit 1 does not block.
- `PostToolUse` cannot stop or undo an edit; use `PreToolUse` to block before writing.
- A passing check is silent to Claude, so success should be confirmed independently when it matters.
- Full-workspace `tsc` can also surface errors from files other than the one edited.
- Only type checking is covered: no unit, integration or E2E tests were run in this exercise.
- Server code and non-TypeScript files are outside the hook's scope.
