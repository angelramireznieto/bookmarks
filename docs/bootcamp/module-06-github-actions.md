# Module 06 — GitHub Actions: Continuous Integration

## Objective
Add a continuous integration (CI) pipeline that runs automatically on every pull request and
answers one question before a change is merged: *does this branch install, type-check, build
and pass its unit, integration and end-to-end tests on a clean machine?*

The pipeline lives in a single file, `.github/workflows/ci.yml`, and reuses the npm scripts the
project already defines (`npm run test:server`, `npm run test:web`, `npm run test:e2e`,
`npm run e2e:install`, `npm run build -w web`). No application code was changed for CI.

## What CI is
Continuous integration means every proposed change is built and tested automatically, in a
fresh and reproducible environment, before it reaches the main branch. It replaces "it works on
my machine" with a shared, recorded verdict attached to the pull request.

In this project, CI covers what `CLAUDE.md` already asks developers to do by hand ("Run the
relevant tests before saying a task is done"), plus a static type-check and a production build.

## Architecture

```mermaid
flowchart TD
    PR[Pull request event<br/>opened / synchronize / reopened] --> C{Concurrency group<br/>ci-pr-&lt;PR number&gt;}
    C -- newer run cancels older --> J1

    subgraph J1[Job: checks — ubuntu-latest, 15 min]
        A1[actions/checkout@v4] --> A2[actions/setup-node@v4<br/>Node 20 + npm cache]
        A2 --> A3[npm ci]
        A3 --> A4[tsc -p server/tsconfig.json]
        A3 --> A5[npm run build -w web]
        A3 --> A6[npm run test:server]
        A3 --> A7[npm run test:web]
    end

    J1 -- needs: checks<br/>only if checks succeeded --> J2

    subgraph J2[Job: e2e — ubuntu-latest, 20 min]
        B1[actions/checkout@v4] --> B2[actions/setup-node@v4<br/>Node 20 + npm cache]
        B2 --> B3[npm ci]
        B3 --> B4[npm run e2e:install -- --with-deps]
        B4 --> B5[npm run test:e2e<br/>Playwright: server :3001, legacy :3002, web :5173]
        B5 --> B6[actions/upload-artifact@v4<br/>unless cancelled]
    end

    J2 --> R[Check results on the PR]
```

Steps A4–A7 run in sequence, not in parallel; the diagram shows that each of them depends only
on `npm ci` succeeding (see [Steps](#steps)).

## YAML fundamentals
A workflow is a YAML document. The parts used here:

- **Mappings** (`key: value`) and **sequences** (`- item`).
- **Block scalars**: `path: |` keeps line breaks, so each line is a separate path.
- **Expressions**: `${{ ... }}` is evaluated by GitHub Actions before the step runs, e.g.
  `${{ github.event.pull_request.number }}`. In `if:` the `${{ }}` wrapper is optional; this
  workflow writes it explicitly.
- Indentation is significant; a mis-indented key silently changes meaning or fails validation.

## The workflow file

Full content of `.github/workflows/ci.yml` as committed in `b4721c8`:

```yaml
name: Continuous Integration

on:
  pull_request:
    types: [opened, synchronize, reopened]

permissions:
  contents: read

concurrency:
  group: ci-pr-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  checks:
    name: checks
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Setup Node 20
        uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm

      - name: Install dependencies
        id: install
        run: npm ci

      - name: Type-check backend
        if: ${{ !cancelled() && steps.install.outcome == 'success' }}
        run: npx --no -- tsc -p server/tsconfig.json

      - name: Build frontend
        if: ${{ !cancelled() && steps.install.outcome == 'success' }}
        run: npm run build -w web

      - name: Server tests
        if: ${{ !cancelled() && steps.install.outcome == 'success' }}
        run: npm run test:server

      - name: Web tests
        if: ${{ !cancelled() && steps.install.outcome == 'success' }}
        run: npm run test:web

  e2e:
    name: e2e
    needs: checks
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Setup Node 20
        uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm

      - name: Install dependencies
        run: npm ci

      - name: Install Chromium and system dependencies
        run: npm run e2e:install -- --with-deps

      - name: E2E tests
        run: npm run test:e2e

      - name: Upload Playwright artifacts
        if: ${{ !cancelled() }}
        uses: actions/upload-artifact@v4
        with:
          name: playwright-pr-${{ github.event.pull_request.number }}-attempt-${{ github.run_attempt }}
          path: |
            playwright-report/
            reports/results/playwright.json
            test-results/
          if-no-files-found: ignore
          retention-days: 14
```

## Triggers
```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened]
```
- `opened` — a pull request is created.
- `synchronize` — new commits are pushed to the PR's head branch.
- `reopened` — a closed PR is reopened.

For `pull_request`, GitHub checks out a **merge commit** of the head branch into the base branch
(`refs/pull/<n>/merge`), so CI tests what the code would look like after merging, not only the
branch in isolation.

Not triggered: pushes to `main`, direct pushes to branches without a PR, schedules, and manual
runs (`workflow_dispatch` is not declared). See [Limitations](#limitations).

## Jobs
| Job | Purpose | Depends on | Timeout |
|---|---|---|---|
| `checks` | Install, type-check backend, build frontend, server and web tests | — | 15 min |
| `e2e` | Playwright end-to-end tests against real server + Vite processes | `checks` | 20 min |

Each job runs on its **own fresh virtual machine**. Nothing on disk is shared between jobs, which
is why `e2e` repeats checkout, Node setup and `npm ci`.

`timeout-minutes` caps how long a job may run; a hung process (e.g. a dev server that never
becomes ready) fails the job instead of consuming the default 6-hour limit.

## Steps
A step is either an **action** (`uses:`) or a **shell command** (`run:`). Steps in a job run in
order, on the same machine, sharing the working directory.

The `checks` job is designed to **report every failure in one run**. By default a step is
skipped once an earlier step fails. Here each verification step has:

```yaml
if: ${{ !cancelled() && steps.install.outcome == 'success' }}
```

- `steps.install.outcome == 'success'` — only run if `npm ci` (the step with `id: install`)
  succeeded; without dependencies the later steps would fail with noise.
- `!cancelled()` — replaces the implicit `success()` check, so a failing type-check does not
  hide a failing test, but a cancelled run (e.g. superseded by a newer push) stops.

The job still ends as **failed** if any step failed; the `if:` only controls whether the
remaining steps execute.

The `e2e` job uses default behaviour: a failure stops the job, except for the upload step,
which has `if: ${{ !cancelled() }}` so reports are uploaded precisely when tests fail.

## Runners
`runs-on: ubuntu-latest` selects a GitHub-hosted Linux runner. `ubuntu-latest` is a moving label
that GitHub re-points to newer Ubuntu images over time; the exact image version used by a run is
printed in the "Set up job" section of its log. No self-hosted runners are used.

## `uses`, `with` and `run`
- `uses: owner/repo@ref` — runs a published action at a given ref. This workflow pins to major
  version tags (`@v4`), not commit SHAs.
- `with:` — inputs passed to that action (e.g. `node-version: 20`, `cache: npm`).
- `run:` — a shell command executed on the runner.

Actions used:

| Action | Role |
|---|---|
| `actions/checkout@v4` | Clones the repository (the PR merge ref) into the workspace |
| `actions/setup-node@v4` | Installs Node 20 and restores/saves the npm download cache |
| `actions/upload-artifact@v4` | Uploads Playwright outputs so they can be downloaded from the run |

## Variables and contexts
The workflow declares **no custom `env:` variables and no repository variables (`vars`)**. It
relies on built-in contexts:

| Expression | Value | Used for |
|---|---|---|
| `github.event.pull_request.number` | PR number | Concurrency group, artifact name |
| `github.run_attempt` | 1 on first run, increments on "Re-run" | Unique artifact name per attempt |
| `steps.install.outcome` | `success` / `failure` / … | Gating verification steps |

GitHub-hosted runners also set `CI=true` in the environment. The Playwright config reads it:

```ts
forbidOnly: !!process.env.CI,
```

so a stray `test.only` fails the E2E run in CI instead of silently skipping other tests.

The application's own variables (`PORT`, `DB_PATH`) are not set in the workflow; the Playwright
config sets them per web server (ports 3001/3002 and temporary DB files).

## Secrets
The workflow uses **no secrets** (`secrets.*` is never referenced). Tests run against local
processes and temporary SQLite files; no external service or credential is needed.

This matters for pull requests from forks: GitHub does not pass repository secrets to
`pull_request` runs from forks, and this workflow works the same either way.

## `GITHUB_TOKEN` and permissions
For every run GitHub creates a short-lived `GITHUB_TOKEN` scoped to the repository.
`actions/checkout` uses it by default to clone. The workflow restricts it at the top level:

```yaml
permissions:
  contents: read
```

When a `permissions` block is present, every scope not listed is set to `none`. So the token can
read repository contents and nothing else: it cannot push, comment on the PR, create releases or
change issues. This follows least privilege; the pipeline only needs to read code.

Artifact upload does not need an extra `permissions` scope; it uses the runner's own
artifact service credentials.

## Dependency installation: `npm ci`
`npm ci` (clean install) is used instead of `npm install`:

- Installs **exactly** what `package-lock.json` records; it never rewrites the lockfile.
- Fails if `package.json` and `package-lock.json` disagree, surfacing an un-committed lockfile
  change.
- Deletes any existing `node_modules` first, so the result does not depend on prior state.
- Installs all workspaces (`server`, `web`) from the root lockfile in one command.

## Caching
```yaml
- uses: actions/setup-node@v4
  with:
    node-version: 20
    cache: npm
```

`cache: npm` caches npm's **download cache** (`~/.npm`), keyed on the hash of
`package-lock.json`. It does **not** cache `node_modules`; `npm ci` still runs every time but
fetches packages from the local cache instead of the registry when the key matches. A lockfile
change produces a new key.

Not cached: the Playwright Chromium download and its system packages, which are installed on
every `e2e` run.

## Concurrency
```yaml
concurrency:
  group: ci-pr-${{ github.event.pull_request.number }}
  cancel-in-progress: true
```

All runs for the same PR share one group. When a new commit is pushed while a run is still in
progress, the older run is cancelled and only the newest commit is tested. Runs for different
PRs use different groups and do not interfere. Cancelled runs show as *cancelled*, not *failed*.

## Job dependencies: `needs`
```yaml
e2e:
  needs: checks
```

`e2e` starts only after `checks` finishes **successfully**. If type-check, build or unit tests
fail, `e2e` is skipped. Rationale: E2E is the slowest and most expensive job (browser install,
three server processes), so it should not run on code that is already known to be broken.

## Static analysis
The project has **no linter or formatter** (`CLAUDE.md`: "Not set up"). Static analysis in CI
is limited to the TypeScript compiler:

- **Backend**: `npx --no -- tsc -p server/tsconfig.json`. `server/tsconfig.json` has
  `"noEmit": true` and `"strict": true`, so this is a pure type-check; no files are written.
  `--no` prevents `npx` from downloading a package if `typescript` is not installed locally;
  it fails instead of running an unexpected binary.
- **Frontend**: `npm run build -w web` runs the web workspace's `build` script, `tsc && vite build`,
  which type-checks the React code and then produces a production bundle. A build failure
  (e.g. a bad import) is caught here even if unit tests pass.

The server has no build step (it runs with `tsx`), so type-checking is its only compile-time gate.

## Tests
| Step | Command | Runner | Scope |
|---|---|---|---|
| Server tests | `npm run test:server` → `npm test -w server` → `vitest run` | Vitest (Node) | Server unit/integration tests |
| Web tests | `npm run test:web` → `npm test -w web` → `vitest run` | Vitest (jsdom) | React unit tests |
| E2E tests | `npm run test:e2e` → `playwright test -c tests/e2e/playwright.config.ts` | Playwright (Chromium) | Full app in a browser |

E2E details that come from `tests/e2e/playwright.config.ts`, not from the workflow:

- Playwright starts three web servers itself: API on `:3001`, legacy pre-tags API on `:3002`,
  Vite on `:5173`, each with `reuseExistingServer: false` and a 30 s start timeout.
- Databases live in a fresh temp directory per run, removed on exit.
- `workers: 1`, `fullyParallel: false`, `retries: 0` — tests run serially and a flaky test is not
  retried.

Browser install: `npm run e2e:install -- --with-deps` expands to
`playwright install chromium --with-deps`, which also installs the Linux system libraries
Chromium needs on a clean Ubuntu runner.

## Artifacts
```yaml
- name: Upload Playwright artifacts
  if: ${{ !cancelled() }}
  uses: actions/upload-artifact@v4
  with:
    name: playwright-pr-${{ github.event.pull_request.number }}-attempt-${{ github.run_attempt }}
    path: |
      playwright-report/
      reports/results/playwright.json
      test-results/
    if-no-files-found: ignore
    retention-days: 14
```

| Path | Produced by | Content |
|---|---|---|
| `playwright-report/` | `html` reporter | Browsable HTML report |
| `reports/results/playwright.json` | `json` reporter | Machine-readable results (also read by the `failure-reporter` agent) |
| `test-results/` | `outputDir` | Traces and screenshots, only for failed tests |

- Uploaded on success **and** failure (skipped only if the run is cancelled).
- The name includes PR number and attempt, so a re-run does not collide with the previous upload
  (artifact names must be unique within a run in v4).
- `if-no-files-found: ignore` — a missing path does not fail the step. For example,
  `test-results/` may be empty on a fully passing run. The side effect is that a silently
  missing report is not flagged.
- Retained for 14 days, then deleted by GitHub.

All three paths are git-ignored, so they never end up in commits.

Whether an artifact was actually produced for a given run must be checked on the run's summary
page; see [Results observed on GitHub](#results-observed-on-github).

## Exit codes
GitHub Actions decides pass/fail per step from the process **exit code**:

- `0` → step succeeded.
- Any non-zero → step failed, job marked failed (subject to the `if:` rules above).

`run:` steps on Linux use bash with `-e`, so the script stops at the first failing command. Each
`run:` here is a single command, so its exit code is the step's result. The tools used all
follow this convention: `tsc` exits non-zero on type errors, `vite build` on build errors,
`vitest run` and `playwright test` on any failed test, `npm ci` on install or lockfile mismatch.

Job results then roll up: if `checks` fails, `e2e` is skipped via `needs`, and the PR shows a
failing check.

## Results observed locally

> **Pending evidence.** No tests were executed while writing this document. Paste the
> observed local output below (command, exit code, test counts and duration exactly as printed).

| Command | Exit code | Result as printed |
|---|---|---|
| `npx --no -- tsc -p server/tsconfig.json` | _pending_ | _pending_ |
| `npm run build -w web` | _pending_ | _pending_ |
| `npm run test:server` | _pending_ | _pending_ |
| `npm run test:web` | _pending_ | _pending_ |
| `npm run test:e2e` | _pending_ | _pending_ |

Local environment (Node and npm versions as reported by `node -v` / `npm -v`): _pending_.

## Results observed on GitHub

> **Pending evidence.** Fill from the Actions run of the pull request. Do not record artifacts or
> durations that are not visible in the run.

- Pull request: _pending_
- Run URL: _pending_
- Trigger event / attempt: _pending_
- Job `checks`: _pending_ (status and duration as shown)
- Job `e2e`: _pending_ (status and duration as shown)
- Artifact `playwright-pr-<n>-attempt-<k>`: _pending_ (listed on the run summary? yes/no)
- Runner image reported in "Set up job": _pending_

### Actions runtime warning

> **Pending evidence.** Record here only if the run's annotations show it.

GitHub has been deprecating the Node.js 20 runtime that JavaScript actions such as
`actions/checkout@v4`, `actions/setup-node@v4` and `actions/upload-artifact@v4` run on. When
that applies, the run summary shows an annotation warning that these actions use a deprecated
Node runtime. This warning concerns the **runtime of the actions themselves**, not the
`node-version: 20` the project's code is tested with, and it does not fail the run.

- Warning observed: _pending (yes/no)_
- Exact annotation text: _pending_
- Affected actions as listed: _pending_

If it appears, the fix is to move each action to the major version that runs on the newer
runtime once one is published and verified; that change is out of scope for this module.

## Security
- **Least-privilege token**: `permissions: contents: read`; all other scopes are `none`.
- **No secrets** in the workflow, so nothing can leak from logs or forked PRs.
- **`pull_request`, not `pull_request_target`**: code from a PR runs with the PR's own read-only
  context, never with write access to the base repository.
- **No untrusted input interpolated into `run:`**: the only expressions used in commands or
  names are the PR number and run attempt (integers), not PR titles, bodies or branch names,
  which avoids script injection.
- **`npx --no`**: refuses to download an unexpected package instead of running it.
- **Lockfile-exact installs** with `npm ci`.
- **Residual risk**: actions are pinned to major tags (`@v4`), not commit SHAs, so a moved tag
  would change the code that runs. Pinning to SHAs is stricter but needs update automation.
- Artifacts are visible to anyone with read access to the repository; the test fixtures contain
  no real user data.

## Limitations
- **Only pull requests** trigger CI. Pushes to `main` and manual runs are not covered; there is no
  `workflow_dispatch`.
- **Merge blocking is not configured by this file.** Making the `checks`/`e2e` checks required
  is a branch protection setting in GitHub and is not part of this change.
- **Node version is pinned only in CI** (20). The repository has no `.nvmrc` or `engines` field,
  so local runs may use a different Node version.
- **No linter or formatter**; static analysis is TypeScript-only.
- **Duplicate setup**: `e2e` repeats checkout, Node setup and `npm ci` because jobs do not share
  disk.
- **Playwright browsers are not cached**; Chromium and its system dependencies are downloaded
  every run.
- **Single browser** (Chromium) and single OS (Ubuntu); no matrix.
- **No retries** for E2E (`retries: 0`): a flaky test fails the run.
- `if-no-files-found: ignore` hides a missing report.
- `CLAUDE.md` still lists "no CI" under *Not set up*; that file was intentionally not changed in
  this module.

## Steps to reproduce

### Locally (same commands as CI)
Use Node 20 to match the runner.

```bash
npm ci
npx --no -- tsc -p server/tsconfig.json
npm run build -w web
npm run test:server
npm run test:web
npm run e2e:install            # CI adds -- --with-deps for Linux system libraries
npm run test:e2e
echo $?                        # 0 = success
```

Ports 3001, 3002 and 5173 must be free before `npm run test:e2e`.
Reports land in `playwright-report/`, `reports/results/playwright.json` and `test-results/`.

### On GitHub
1. Push a branch that contains `.github/workflows/ci.yml`.
2. Open a pull request against `main`; the **Continuous Integration** workflow starts
   (`opened`).
3. Open the PR's **Checks** tab; confirm `checks` runs first and `e2e` starts only after it passes.
4. Push another commit while the run is in progress; confirm the previous run is cancelled
   (`synchronize` + concurrency).
5. On the run summary, check the annotations (runtime warning) and the **Artifacts** section.
6. Optionally re-run the workflow and confirm the artifact name ends in `-attempt-2`.
7. Record the observed outcomes in the two *Results observed* sections above.
