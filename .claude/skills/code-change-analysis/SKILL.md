---
name: code-change-analysis
description: Read-only analysis of code changes (staged, unstaged, and branch commits) using git diff and the project's CLAUDE.md. Reports affected components, risks with severity, and recommended tests in a fixed format. Use when asked to analyze, assess, or summarize changes before a commit, review, or PR.
argument-hint: "[base-ref]"
allowed-tools: Read, Grep, Glob, Bash(git status:*), Bash(git diff:*), Bash(git log:*), Bash(git show:*), Bash(git merge-base:*), Bash(git rev-parse:*), Bash(git ls-files:*)
---

# Code change analysis

## Input
- `BASE` = the first argument (`$ARGUMENTS`) if one is given, otherwise `main`.
- Check it with `git rev-parse --verify BASE`. If it doesn't resolve, stop
  and report that the ref is invalid.

## Rules
- Read-only. Never edit, create, or delete files, and never run commands that
  modify the repository (no commit, add, checkout, stash, reset, or npm scripts).
- Treat CLAUDE.md as the source of project rules. Apply them, don't restate them.
- Contracts are authoritative: report deviations from them, never propose
  changing /contracts.
- Every finding cites `file:line` from the diff or a file you read. If you
  can't back a claim with evidence, list it under "Not verified".

## Procedure
1. Read CLAUDE.md.
2. Collect all changes:
   - `git status --short`
   - Staged: `git diff --cached`
   - Unstaged: `git diff`
   - Branch commits: `git log --oneline BASE..HEAD` and `git diff BASE...HEAD`
   - Untracked: `git ls-files --others --exclude-standard`. Use Read to open
     the files that are relevant: source, tests, specs, config. Skip build
     output, data files, and local artifacts.
   Report each source separately. If one is empty, say so.
3. Group the changed files by component (server, web, contracts, DB schema,
   tests, config/docs).
4. Read related files only when the diff touches them:
   - Read contracts/openapi.yaml and contracts/types.ts when routes,
     request/response shapes, or shared types change.
   - Read specs/<feature>.md when behavior covered by acceptance criteria changes.
   - Read the existing tests for the files the diff changes.
5. Check the diff against the CLAUDE.md rules and the contracts, then assess risk.

## Severity
- **Critical**: the change breaks a contract, can lose data, or makes a schema
  change that fails on existing DB files.
- **High**: functional bug, or an acceptance criterion is no longer met.
- **Medium**: missing test coverage or an unhandled edge case.
- **Low**: style or minor debt.

## Report format (always use exactly this structure)

# Change analysis: BASE...HEAD (+ working tree)
Replace BASE with the ref you resolved, for example `main...HEAD`.

### Summary
<1–3 sentences>

### Change sources
| Source | Files | Notes |
|---|---|---|
| Staged | | |
| Unstaged | | |
| Branch commits (BASE...HEAD) | | |
| Untracked | | |

### Affected components
| Component | Files | Change type |
|---|---|---|

### Risks
| Severity | Risk | Evidence (file:line) | Recommendation |
|---|---|---|---|

### Recommended tests
| Level (unit/integration/E2E) | Scenario | Command |
|---|---|---|

### Not verified
- <claims without evidence, or "None">
