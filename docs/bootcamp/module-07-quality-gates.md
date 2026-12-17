# Module 07 — Automated Validation & Quality Gates

## Objective
Module 06 made CI run on every pull request. Module 07 turns those runs into **quality gates**:
validations whose result is reported in a readable, machine-checkable way and that **decide
whether a pull request can be merged**.

Concretely, this module:

1. Makes every validation step addressable by a **step identifier** and reports its **outcome**.
2. Produces **JUnit XML** reports for the backend and frontend Vitest suites and keeps the
   **Playwright** HTML/JSON reports.
3. Uploads both report sets as **artifacts** with a 14-day retention policy.
4. Writes an **Execution Summary** to the run page through `GITHUB_STEP_SUMMARY`.
5. Configures **branch protection** on `main` so the `checks` and `e2e` status checks are
   **required** before merging.
6. Proves the gate works with a **controlled fault injection**, then **recovers** with
   `git revert`.

All changes to the pipeline live in `.github/workflows/ci.yml`. No application code, tests or
contracts were changed.

| Item | Value |
|---|---|
| Repository | [`miguelmuuklabs/bookmarks`](https://github.com/miguelmuuklabs/bookmarks) |
| Official implementation | [PR #7](https://github.com/miguelmuuklabs/bookmarks/pull/7) — `bootcamp/module-07-quality-gates` → `bootcamp/module-06-github-actions` |
| Fault injection & recovery | [PR #8](https://github.com/miguelmuuklabs/bookmarks/pull/8) — `bootcamp/m07-fault-injection` → `main` |
| Workflow file | `.github/workflows/ci.yml` (workflow name: *Continuous Integration*) |

## Automated validation fundamentals
Automated validation means every change is checked by programs, not by people remembering to run
commands. A validation is useful as a gate only if it has three properties:

| Property | Meaning | How this pipeline provides it |
|---|---|---|
| **Deterministic verdict** | Pass/fail is decided by an exit code, not by reading logs | Each `run:` step's exit code sets its outcome |
| **Observable result** | A human can see *what* passed or failed without opening raw logs | JUnit/Playwright reports, Execution Summary, annotations |
| **Enforced consequence** | A failure actually prevents the change from landing | Required status checks on `main` |

Validations run in this pipeline:

| Validation | Command | Job | Step id |
|---|---|---|---|
| Dependency install | `npm ci` | `checks` | `install` |
| Backend type-check | `npx --no -- tsc -p server/tsconfig.json` | `checks` | `typecheck` |
| Frontend build (type-check + bundle) | `npm run build -w web` | `checks` | `build` |
| Backend tests (Vitest) | `npm run test:server -- -- …` | `checks` | `server_tests` |
| Frontend tests (Vitest, jsdom) | `npm run test:web -- -- …` | `checks` | `web_tests` |
| End-to-end tests (Playwright) | `npm run test:e2e` | `e2e` | `e2e_tests` |

## Quality Gates: definition and purpose
A **quality gate** is a checkpoint with a binary decision: the change either meets the defined
criteria and may proceed, or it does not and is stopped. In this project there are two gates,
one per job:

| Gate | Criteria to pass | Stops |
|---|---|---|
| `checks` | Install, type-check, build, backend and frontend tests all succeed | The `e2e` job (via `needs`) and the merge (required check) |
| `e2e` | All Playwright tests pass against real server + Vite processes | The merge (required check) |

Purpose:

- **Shift failures left**: broken code is detected on the PR, not after merging to `main`.
- **Save cost**: the expensive E2E job runs only on code that already passed the cheap checks.
- **Remove discretion**: nobody — including administrators — can merge while a gate is red
  (see [Branch protection](#github-branch-protection-configuration)).
- **Leave evidence**: every decision has a run, a summary and downloadable reports.

A CI pipeline **without** required checks is only a report; it becomes a gate when branch
protection uses its result.

## Execution statuses
GitHub Actions uses two related vocabularies:

- **Step `outcome`** — the result of a step *before* `continue-on-error` is applied.
- **Job / check `conclusion`** — the final result shown on the PR.

| Status | Meaning | Typical cause in this pipeline | Effect on a required check |
|---|---|---|---|
| `success` | Ran and exited with code `0` | All validations passed | Satisfies the requirement |
| `failure` | Ran and exited non-zero | Test failure, type error, injected `exit 1` | Blocks merge |
| `skipped` | Did not run because its `if:` / `needs` condition was false | `e2e` after `checks` failed; validation steps after `npm ci` failed | Does **not** satisfy the requirement (see below) |
| `cancelled` | Stopped before finishing | Newer push in the same concurrency group; manual cancel; timeout | Does not satisfy the requirement |

The summary script maps each outcome to an icon:

```js
const status = (o) => ({ success: "✅ success", failure: "❌ failure", skipped: "⏭️ skipped", cancelled: "🚫 cancelled" })[o] || "❔ not available";
```

A step that never got an `outcome` (for example, the job was cancelled before reaching it)
renders as `❔ not available` instead of an empty cell.

## Status Checks vs Required Status Checks

| | Status check | Required status check |
|---|---|---|
| What it is | A result (job conclusion) reported on a commit / PR | A status check that branch protection lists as mandatory |
| Where it is defined | Automatically, by each job in a workflow (`name: checks`, `name: e2e`) | Repository **Settings → Branches / Rulesets** for a target branch |
| Effect when red | Visible on the PR; merging is still possible | Merge button disabled: *"Merging is blocked due to failing merge requirements."* |
| Effect when missing / skipped | Nothing | Merge stays blocked until the check reports `success` |
| Scope | Any branch, any PR | Only PRs targeting the protected branch |

The **check name** is the job's `name:` value. That is why both jobs set an explicit, stable name:

```yaml
jobs:
  checks:
    name: checks
  ...
  e2e:
    name: e2e
    needs: checks
```

Renaming a job would create a *new* check name and leave the required one permanently pending.

## Branch Protection Rules
Branch protection is a repository setting (not a file in the repo) that constrains how a branch
can change. It is what converts the CI result into a merge decision. The rules used here protect
against three risks:

| Risk | Rule that addresses it |
|---|---|
| Code reaching `main` without CI | Require a pull request before merging |
| Merging with a red or missing check | Require status checks to pass (`checks`, `e2e`) |
| Merging a PR tested against an old `main` | Require branches to be up to date before merging |
| Administrators bypassing the gate | Do not allow bypassing the above settings |
| Rewriting or deleting history on `main` | Force pushes and deletions disabled |

The exact configuration is in
[GitHub branch protection configuration](#github-branch-protection-configuration).

## JUnit XML reporting
JUnit XML is a de-facto standard format for test results, understood by CI servers, test
dashboards and IDEs. Vitest writes it through its built-in `junit` reporter.

```yaml
- name: Server tests
  id: server_tests
  if: ${{ !cancelled() && steps.install.outcome == 'success' }}
  run: npm run test:server -- -- --reporter=default --reporter=junit --outputFile.junit=../reports/results/junit-server.xml

- name: Web tests
  id: web_tests
  if: ${{ !cancelled() && steps.install.outcome == 'success' }}
  run: npm run test:web -- -- --reporter=default --reporter=junit --outputFile.junit=../reports/results/junit-web.xml
```

- Two reporters are active: `default` keeps the human-readable console output in the log;
  `junit` writes the XML file.
- `--outputFile.junit=` sets the file for that reporter only.
- Vitest runs with the **workspace directory** (`server/` or `web/`) as its working directory, so
  the path starts with `../` to land in the repository root's `reports/results/`, which is
  git-ignored.

| File | Suite |
|---|---|
| `reports/results/junit-server.xml` | Backend (Express + SQLite) Vitest tests |
| `reports/results/junit-web.xml` | Frontend (React, jsdom) Vitest tests |

The Execution Summary parses these files. It sums the `tests`, `failures`, `errors` and
`skipped` attributes of every `<testsuite>` element (not the `<testsuites>` root, which would
count every test twice). If a file is missing or an attribute cannot be read, the row shows
*data not available* rather than a guessed number.

## Playwright reporting
The Playwright reporters are configured in `tests/e2e/playwright.config.ts`, not in the workflow:

```ts
reporter: [
  ["list"],
  ["html", { open: "never", outputFolder: join(repoRoot, "playwright-report") }],
  ["json", { outputFile: join(repoRoot, "reports/results/playwright.json") }],
],
retries: 0,
outputDir: join(repoRoot, "test-results"),
use: { trace: "retain-on-failure", ... }
```

| Output | Reporter / setting | Used for |
|---|---|---|
| Console list | `list` | Live log in the job |
| `playwright-report/` | `html` | Browsable report, downloadable as artifact |
| `reports/results/playwright.json` | `json` | Execution Summary (`stats`) and the `failure-reporter` agent |
| `test-results/` | `outputDir` + `trace: retain-on-failure` | Traces/screenshots of failed tests only |

The e2e summary reads `stats.expected`, `stats.unexpected`, `stats.flaky` and `stats.skipped`
from the JSON report:

| Playwright stat | Meaning |
|---|---|
| `expected` | Tests that ended with their expected status (passed) |
| `unexpected` | Tests that failed |
| `flaky` | Tests that failed then passed on retry (always `0` here, `retries: 0`) |
| `skipped` | Tests skipped by `test.skip` / annotations |

## Artifacts and retention policies
Each job uploads its reports with `actions/upload-artifact@v4`.

```yaml
- name: Upload JUnit reports
  if: ${{ !cancelled() }}
  uses: actions/upload-artifact@v4
  with:
    name: junit-pr-${{ github.event.pull_request.number }}-attempt-${{ github.run_attempt }}
    path: |
      reports/results/junit-server.xml
      reports/results/junit-web.xml
    if-no-files-found: warn
    retention-days: 14
```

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

| | JUnit artifact | Playwright artifact |
|---|---|---|
| Job | `checks` | `e2e` |
| Name | `junit-pr-<PR>-attempt-<n>` | `playwright-pr-<PR>-attempt-<n>` |
| Uploaded when | Always, unless the run is cancelled | Always, unless cancelled — **but only if the `e2e` job runs** |
| Missing files | `warn` — an annotation flags a missing XML | `ignore` — `test-results/` is normally empty on a green run |
| Retention | 14 days | 14 days |

Design decisions:

- **`if: ${{ !cancelled() }}`** — reports are most valuable when tests *fail*, so the upload must
  not be skipped after a failure.
- **`-attempt-<n>`** suffix — artifact names must be unique within a run in v4; re-running a
  workflow would otherwise collide.
- **`warn` for JUnit** — those files are always expected; a missing one indicates a broken
  reporter configuration and should be visible.
- **14 days** — long enough to review a PR, short enough to limit storage; the repository
  default retention is longer and would keep reports nobody reads.

Consequence for the evidence below: a green run produces **2** artifacts; a run where `checks`
fails produces **1** (only JUnit), because `e2e` is skipped and never uploads.

## Execution Summary and `GITHUB_STEP_SUMMARY`
`GITHUB_STEP_SUMMARY` is an environment variable that points to a file. Markdown appended to it
is rendered on the run's summary page, under the job. Each job ends with an **Execution summary**
step that writes one table set:

```yaml
# Reports only; never changes the job result (a failed validation step already failed it).
- name: Execution summary
  if: ${{ !cancelled() }}
  env:
    PR_NUMBER: ${{ github.event.pull_request.number }}
    MERGE_SHA: ${{ github.sha }}
    HEAD_SHA: ${{ github.event.pull_request.head.sha }}
    RUN_ID: ${{ github.run_id }}
    RUN_ATTEMPT: ${{ github.run_attempt }}
    OUT_INSTALL: ${{ steps.install.outcome }}
    OUT_TYPECHECK: ${{ steps.typecheck.outcome }}
    OUT_BUILD: ${{ steps.build.outcome }}
    OUT_SERVER: ${{ steps.server_tests.outcome }}
    OUT_WEB: ${{ steps.web_tests.outcome }}
  run: |
    node <<'EOF'
    ...
    fs.appendFileSync(e.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
    EOF
```

The `checks` summary contains:

1. **Context** — PR number, head commit, merge commit tested (`github.sha` is the PR merge
   commit), execution ID and attempt.
2. **Validation outcomes** — install, type-check, build, backend tests, frontend tests.
3. **JUnit totals** — tests / failures / errors / skipped per report and in total.

The `e2e` summary contains the same context, the `E2E tests` step outcome and the Playwright
`expected / unexpected / flaky / skipped` counts.

Implementation notes:

- The script runs with `node` (already installed by `setup-node`), using a **quoted heredoc**
  (`<<'EOF'`) so the shell does not expand `$` or backticks inside the JavaScript.
- All GitHub expressions are passed through `env:` and read as `process.env.*`; none is
  interpolated into the script text (see [Security](#security-considerations-and-limitations)).
- The step is **report-only**: it always exits `0` and never decides pass/fail. If a report is
  missing it prints *data not available*; it never invents counts.

## Step identifiers and outcomes
An `id:` makes a step's results addressable from later steps through the `steps` context:

| Expression | Value |
|---|---|
| `steps.<id>.outcome` | `success`, `failure`, `cancelled` or `skipped` — before `continue-on-error` |
| `steps.<id>.conclusion` | Same, after `continue-on-error` (identical here; it is never used) |

Step ids in this workflow and where they are consumed:

| Job | Step id | Consumed by |
|---|---|---|
| `checks` | `install` | `if:` of every validation step; summary (`OUT_INSTALL`) |
| `checks` | `typecheck` | Summary (`OUT_TYPECHECK`) |
| `checks` | `build` | Summary (`OUT_BUILD`) |
| `checks` | `server_tests` | Summary (`OUT_SERVER`) |
| `checks` | `web_tests` | Summary (`OUT_WEB`) |
| `e2e` | `e2e_tests` | Summary (`OUT_E2E`) |

The validation steps keep Module 06's condition:

```yaml
if: ${{ !cancelled() && steps.install.outcome == 'success' }}
```

so a failing type-check does not hide a failing test — every validation runs and reports in the
same execution — while nothing runs on top of a failed `npm ci`.

## npm argument forwarding and reporters
The root script delegates to the workspace, which delegates to Vitest:

```
npm run test:server  →  npm test -w server  →  vitest run
```

Arguments after `--` are passed to the script being run, so reaching Vitest needs **two** `--`:

```bash
npm run test:server -- -- --reporter=default --reporter=junit --outputFile.junit=../reports/results/junit-server.xml
#                   │  │
#                   │  └─ ends "npm test -w server" options → appended to "vitest run"
#                   └──── ends root "npm run" options → appended to "npm test -w server"
```

```mermaid
flowchart LR
    A["npm run test:server -- -- ARGS"] -->|first -- consumed| B["npm test -w server -- ARGS"]
    B -->|second -- consumed| C["vitest run ARGS"]
    C --> D["junit-server.xml<br/>(cwd: server/)"]
```

With a single `--`, the flags would be consumed by the inner `npm test` and never reach Vitest.
This is also why the output path is relative to the **workspace**: `../reports/results/…`.

Playwright needs no forwarding: `npm run test:e2e` runs `playwright test` directly and its
reporters are defined in the config file.

## Pipeline architecture and job dependencies

```mermaid
flowchart TD
    PR["pull_request<br/>opened / synchronize / reopened"] --> CG{"concurrency<br/>ci-pr-&lt;PR&gt;<br/>cancel-in-progress"}
    CG --> CHK

    subgraph CHK["Job: checks (ubuntu-latest, 15 min)"]
        direction TB
        S1[Checkout] --> S2[Setup Node 20 + npm cache]
        S2 --> S3["npm ci<br/>id: install"]
        S3 --> S4["tsc server<br/>id: typecheck"]
        S4 --> S5["build web<br/>id: build"]
        S5 --> S6["Vitest server + JUnit<br/>id: server_tests"]
        S6 --> S7["Vitest web + JUnit<br/>id: web_tests"]
        S7 --> S8["Upload JUnit reports<br/>if: !cancelled()"]
        S8 --> S9["Execution summary<br/>if: !cancelled()"]
    end

    CHK -- "needs: checks<br/>runs only on success" --> E2E

    subgraph E2E["Job: e2e (ubuntu-latest, 20 min)"]
        direction TB
        E1[Checkout] --> E2[Setup Node 20 + npm cache]
        E2 --> E3[npm ci]
        E3 --> E4["playwright install chromium --with-deps"]
        E4 --> E5["npm run test:e2e<br/>id: e2e_tests"]
        E5 --> E6["Upload Playwright artifacts<br/>if: !cancelled()"]
        E6 --> E7["Execution summary<br/>if: !cancelled()"]
    end

    CHK --> RC1(["Status check: checks"])
    E2E --> RC2(["Status check: e2e"])
    RC1 --> BP{"Branch protection on main<br/>both required = success?"}
    RC2 --> BP
    BP -- yes --> M[Merge enabled]
    BP -- no --> X[Merge blocked]
```

Job dependency behaviour:

| `checks` conclusion | `e2e` | Artifacts | Merge into `main` |
|---|---|---|---|
| `success` | runs | 2 (JUnit + Playwright) | Allowed only if `e2e` also succeeds |
| `failure` | `skipped` | 1 (JUnit) | Blocked |
| `cancelled` | `skipped` | 0–1 | Blocked (waits for a new run) |

## GitHub branch protection configuration
Configured in **Settings → Branches** for the `main` branch (UI configuration; nothing in the
repository records it):

| Setting | Value |
|---|---|
| Protected branch | `main` |
| Require a pull request before merging | Enabled |
| Require approvals | Disabled |
| Require status checks to pass before merging | Enabled |
| Required checks | `checks`, `e2e` |
| Require branches to be up to date before merging | Enabled |
| Do not allow bypassing the above settings | Enabled |
| Allow force pushes | Disabled |
| Allow deletions | Disabled |

Notes:

- **Approvals are disabled** because this is a single-developer bootcamp repository; the gate is
  enforced by automation, not by review. In a team setting, at least one approval would be added.
- **Up to date** means the PR head must include the latest `main`. Combined with the
  `pull_request` merge commit, the check result reflects what `main` will actually contain.
- **Do not allow bypassing** applies the rules to administrators too; without it, a repository
  admin could merge a red PR.
- The required checks only protect **`main`**. PR #7 targets `bootcamp/module-06-github-actions`,
  which is not protected, so its checks were informative only (see next section).

### Why `e2e` is required even though it depends on `checks`
A `skipped` job **does not independently guarantee merge blocking**. Whether a skipped required
check blocks a merge depends on how the check is reported and configured; in GitHub, a check
that concludes as *skipped* can be treated as passing for some protection setups. In this
pipeline the guarantee comes from the combination:

1. `checks` is itself required and concludes `failure` → that alone blocks the merge.
2. `e2e` is required so that a green `checks` with a red `e2e` also blocks.

Making only `e2e` required and relying on it being skipped when `checks` fails would therefore
not be a safe gate. Both checks must be listed.

## Why two Pull Requests were used

| | PR #7 — official | PR #8 — experimental |
|---|---|---|
| Purpose | Deliver the permanent Module 07 implementation | Prove that the gate blocks a merge and that recovery unblocks it |
| Source | `bootcamp/module-07-quality-gates` | `bootcamp/m07-fault-injection` |
| Target | `bootcamp/module-06-github-actions` | `main` |
| Protected target? | No | Yes (`checks` + `e2e` required) |
| Contains the injected failure? | Never | Yes, then reverted |

Reasons:

- **The bootcamp branches are stacked.** Each module PR targets the previous module's branch so
  its diff shows only that module's changes. That branch is not protected, so PR #7 cannot show
  merge blocking.
- **Branch protection applies to `main`.** Demonstrating *"Merging is blocked"* requires a PR
  that targets `main`.
- **The permanent history stays clean.** The fault-injection and revert commits live only on
  the experimental branch; the official implementation never contains a deliberately broken
  commit (consistent with `CLAUDE.md`: *never commit failing tests* on delivery branches).

## Controlled Fault Injection
**Goal:** make the `checks` gate fail in a known, reversible way and observe the consequences:
skipped `e2e`, one artifact, blocked merge.

**What was changed:** one step was appended to the end of the `checks` job **in the workflow**,
after the Execution summary:

```yaml
      - name: Controlled quality gate failure
        run: |
          echo "::error::Intentional quality gate failure"
          exit 1
```

**What was not changed:** no application code and no test. All backend and frontend tests still
pass. This isolates the experiment: the only variable is the gate's exit code, so the observed
behaviour is attributable to the gate mechanism, not to a real defect.

```mermaid
sequenceDiagram
    participant Dev as Developer
    participant GH as GitHub PR #8 (→ main)
    participant CK as Job checks
    participant E2 as Job e2e
    participant BP as Branch protection

    Dev->>GH: push fault-injection commit (88290eb)
    GH->>CK: run 50081451695
    CK->>CK: install / typecheck / build ✅
    CK->>CK: server tests 215 ✅ · web tests 178 ✅
    CK->>CK: upload JUnit (artifact 1) · write summary
    CK->>CK: Controlled quality gate failure → exit 1 ❌
    CK-->>GH: checks = failure
    GH-->>E2: needs not met → skipped
    GH->>BP: evaluate required checks
    BP-->>GH: "Merging is blocked due to failing merge requirements."
    Dev->>GH: push git revert --no-edit 88290eb
    GH->>CK: run 50082067689 → success
    CK->>E2: e2e runs → success (136 expected)
    BP-->>GH: merge button enabled
```

### Why the JUnit reports show success while the workflow fails
The JUnit files describe **test results**, not the **job result**. The tests ran and passed (215
backend, 178 frontend), so the XML correctly contains zero failures. The job failed later, in a
step that runs no tests. The Execution summary also runs *before* the injected step, so its
validation table shows every validation as `success`. This illustrates an important principle:

> A green test report is necessary but not sufficient. The gate's verdict is the **job
> conclusion**, which combines every step's exit code.

## Exit codes and error annotations

| Mechanism | Effect |
|---|---|
| `exit 0` | Step `success` |
| `exit <non-zero>` (here `exit 1`) | Step `failure` → job `failure` → `needs` dependants `skipped` |
| `echo "::error::<message>"` | Workflow command: creates an **error annotation** on the run summary and in the PR checks view |
| `echo "::warning::<message>"` | Same, as a warning |

An annotation **does not** change the exit code by itself; it only makes the reason visible. The
injected step uses both: `::error::` to explain *why*, `exit 1` to actually fail.

`run:` steps use `bash -e {0}` on Linux, so the first failing command stops the script. In the
summary steps the script always reaches `appendFileSync` and exits `0`, so they never mask or
create a failure.

## Recovery using `git revert`
The fault was removed with:

```bash
git revert --no-edit 88290eb
git push
```

- `git revert` creates a **new commit** that applies the inverse diff of the target commit.
  History is preserved: both the injection and its removal remain auditable.
- `--no-edit` accepts the default message `Revert "<original subject>"`.
- The push is a normal `synchronize` event, so the workflow re-runs automatically on PR #8.
- No force push is needed — which matters because force pushes are disabled on `main` and
  rewriting a shared PR branch is discouraged.

| Approach | History | Works with protected branches | Used |
|---|---|---|---|
| `git revert` | Preserved, adds an inverse commit | Yes | ✅ |
| `git reset --hard` + `git push --force` | Rewritten | No (force push disabled on `main`) | ❌ |
| Manual edit + new commit | Preserved, but the link to the fault is implicit | Yes | ❌ |

## Real execution evidence
All figures below come from the GitHub Actions runs and PR pages listed. They were recorded
from the GitHub UI; see [Verified evidence vs limitations](#verified-evidence-vs-limitations).

### 1. Successful execution — official PR #7

| Field | Value |
|---|---|
| PR | [#7](https://github.com/miguelmuuklabs/bookmarks/pull/7) `bootcamp/module-07-quality-gates` → `bootcamp/module-06-github-actions` |
| Execution | [50078919767](https://github.com/miguelmuuklabs/bookmarks/actions/runs/50078919767) |
| `checks` | success — 36 s |
| `e2e` | success — 2 min 6 s |
| Backend (JUnit) | 215 passed |
| Frontend (JUnit) | 178 passed |
| Playwright | 136 passed |
| **Total** | **529 passed** (215 + 178 + 136) |
| Artifacts | 2 (one `junit-pr-7-attempt-<n>`, one `playwright-pr-7-attempt-<n>`) |

### 2. Controlled fault injection — PR #8

| Field | Value |
|---|---|
| PR | [#8](https://github.com/miguelmuuklabs/bookmarks/pull/8) `bootcamp/m07-fault-injection` → `main` |
| Execution | [50081451695](https://github.com/miguelmuuklabs/bookmarks/actions/runs/50081451695) |
| Commit | `88290eb` |
| Backend (JUnit) | 215 passed |
| Frontend (JUnit) | 178 passed |
| `checks` | **failure** (injected `exit 1`) |
| `e2e` | **skipped** |
| Artifacts | 1 (JUnit only) |
| Total duration | 27 s |
| Merge | **Blocked** — *"Merging is blocked due to failing merge requirements."* |

### 3. Recovery — PR #8

| Field | Value |
|---|---|
| Execution | [50082067689](https://github.com/miguelmuuklabs/bookmarks/actions/runs/50082067689) |
| Recovery commit | Result of `git revert --no-edit 88290eb` |
| `checks` | success |
| `e2e` | success |
| Playwright | 136 expected · 0 unexpected · 0 flaky · 0 skipped |
| Artifacts | 2 |
| Total duration | 2 min 12 s |
| Merge button | **Enabled** |

### Comparison

| | Run 50078919767 (PR #7) | Run 50081451695 (PR #8, fault) | Run 50082067689 (PR #8, recovery) |
|---|---|---|---|
| Target | `bootcamp/module-06-github-actions` | `main` (protected) | `main` (protected) |
| `checks` | ✅ success | ❌ failure | ✅ success |
| `e2e` | ✅ success | ⏭️ skipped | ✅ success |
| Backend / Frontend | 215 / 178 | 215 / 178 | not recorded in the evidence |
| Playwright | 136 passed | not run | 136 expected, 0 unexpected |
| Artifacts | 2 | 1 | 2 |
| Duration | `checks` 36 s, `e2e` 2 min 6 s | 27 s total | 2 min 12 s total |
| Merge | n/a (target not protected) | Blocked | Enabled |

The fault run is faster (27 s) because `e2e` — browser install plus three server processes —
never started. That is the cost saving the `needs` dependency is designed for.

### Actions runtime deprecation warnings
GitHub showed deprecation annotations about the **Node.js runtime used by the JavaScript actions
themselves**. The JavaScript actions used by this workflow are `actions/checkout@v4`,
`actions/setup-node@v4` and `actions/upload-artifact@v4`; the exact annotation text was not recorded.
These must not be confused with the project's Node version:

| | Actions runtime | Project Node.js |
|---|---|---|
| What it is | The Node.js version GitHub uses to execute an action's own code | The Node.js installed by `setup-node` to run `npm ci`, `tsc`, Vitest, Playwright |
| Controlled by | The action's `action.yml` (`runs.using`) and the action's major version | `with: node-version: 20` in `ci.yml` |
| Fixed by | Upgrading the action to a major version that targets the newer runtime | Changing `node-version` |
| Effect on the run | Warning annotation only; the run still succeeds | Determines what the code is tested with |

The warnings did not fail any job. Upgrading the action versions is out of scope for this module
(and would require modifying `ci.yml`).

## Security considerations and limitations

### Security
- **Least privilege**: `permissions: contents: read`. The workflow cannot push, comment or
  change PR status beyond the automatic check results.
- **No secrets** are used; forked PRs behave the same.
- **`pull_request`, not `pull_request_target`**: untrusted PR code never runs with base-repo
  write access.
- **No script injection**: expressions such as SHAs, PR number and step outcomes are passed via
  `env:` and read inside Node; they are not interpolated into `run:` text. The quoted heredoc
  (`<<'EOF'`) prevents shell expansion. PR titles, bodies and branch names are never used.
- **Branch protection without bypass**: administrators are subject to the same gate; force pushes
  and deletions on `main` are disabled.
- **Artifacts** are readable by anyone with repository read access; test fixtures contain no real
  user data. They expire after 14 days.
- **Residual risk**: actions are pinned to major tags (`@v4`), not commit SHAs.

### Limitations
- **Gate scope**: required checks protect only `main`; stacked module branches are not protected.
- **No approvals required**: a single developer can merge their own green PR.
- **Skipped ≠ blocked**: safety relies on `checks` being required as well as `e2e`.
- **Summary order**: the `checks` Execution summary reflects validation steps only. A step added
  after it (such as the injected failure) is not represented in the table, which can make the
  summary look green while the job is red.
- **JUnit only for Vitest**: Playwright produces HTML/JSON, not JUnit; there is no single unified
  report format.
- **Summary parsing is regex-based**: the JUnit parser reads `<testsuite>` attributes with a
  regular expression rather than a full XML parser; unexpected formats yield *data not
  available*.
- **`if-no-files-found: ignore`** on the Playwright artifact can hide a missing report.
- **No retries** (`retries: 0`) — a flaky E2E test fails the gate.
- **Deprecated actions runtime** warnings remain until the actions are upgraded.
- **Branch protection is UI configuration**, not versioned in the repository.

### Verified evidence vs limitations

| Statement | Status |
|---|---|
| Workflow content (steps, ids, reporters, artifacts, retention, summaries) | Verified by reading `.github/workflows/ci.yml` in this repository |
| Injected step content (`::error::` + `exit 1`, placed after the `checks` summary) | Verified by reading the fault-injection commit on the local `bootcamp/m07-fault-injection` branch |
| Test counts, durations, job statuses, artifact counts, merge messages | Reported from the GitHub UI for the runs above; not re-executed while writing this document |
| Branch protection settings | Reported from the repository settings; not stored in the repository |
| Contents of the downloaded artifacts | **Not verified** — this document does not claim the artifacts were downloaded or inspected; only their presence and count on the run page are reported |
| Run links | Built from the execution IDs provided; not opened while writing this document |
| Actions runtime deprecation warnings | Reported as shown on the runs; the exact annotation text and the list of affected actions were not recorded |
| Commit `88290eb` | Hash as recorded on GitHub. In the local clone used to write this document the equivalent commits have different hashes (`ce303cd` injection, `7a305b5` revert) and the `origin` remote points to a different fork; the diff content is the same as described above |
| Recovery run backend/frontend counts | Not part of the recorded evidence; only Playwright stats are reported |
| Tests executed locally for this document | None |

## Step-by-step reproduction guide

### 1. Implement the gate (official PR)
```bash
git checkout bootcamp/module-06-github-actions
git checkout -b bootcamp/module-07-quality-gates
# edit .github/workflows/ci.yml: step ids, JUnit reporters, artifacts, Execution summaries
git add .github/workflows/ci.yml
git commit -m "feat: implement automated validation reporting and quality gates"
git push -u origin bootcamp/module-07-quality-gates
gh pr create --base bootcamp/module-06-github-actions --head bootcamp/module-07-quality-gates
```
Then on the run page: confirm `checks` and `e2e` succeed, the two Execution Summary sections
render, and two artifacts are listed.

### 2. Configure branch protection on `main`
**Settings → Branches → Add branch protection rule** (or edit the existing one) for `main`:

1. Enable *Require a pull request before merging*; leave *Require approvals* off.
2. Enable *Require status checks to pass before merging*.
3. Enable *Require branches to be up to date before merging*.
4. Search and add the checks `checks` and `e2e` (they appear only after they have run at least
   once in the repository).
5. Enable *Do not allow bypassing the above settings*.
6. Leave *Allow force pushes* and *Allow deletions* disabled. Save.

### 3. Inject a controlled failure (experimental PR)
```bash
git checkout bootcamp/module-07-quality-gates
git checkout -b bootcamp/m07-fault-injection
# append to the end of the checks job in .github/workflows/ci.yml:
#      - name: Controlled quality gate failure
#        run: |
#          echo "::error::Intentional quality gate failure"
#          exit 1
git commit -am "test: inject controlled quality gate failure"
git push -u origin bootcamp/m07-fault-injection
gh pr create --base main --head bootcamp/m07-fault-injection
```
Expected: `checks` = failure, `e2e` = skipped, 1 artifact, error annotation *Intentional quality
gate failure*, PR shows *"Merging is blocked due to failing merge requirements."*

### 4. Recover
```bash
git log --oneline -1          # note the fault-injection commit hash
git revert --no-edit <hash>
git push
```
Expected: `checks` and `e2e` succeed, 2 artifacts, Playwright `0 unexpected`, merge button
enabled. Do **not** merge the experimental PR; close it once evidence is collected.

### 5. Reproduce the validations locally (optional)
```bash
npm ci
npx --no -- tsc -p server/tsconfig.json
npm run build -w web
npm run test:server -- -- --reporter=default --reporter=junit --outputFile.junit=../reports/results/junit-server.xml
npm run test:web -- -- --reporter=default --reporter=junit --outputFile.junit=../reports/results/junit-web.xml
npm run e2e:install
npm run test:e2e
ls reports/results/            # junit-server.xml  junit-web.xml  playwright.json
```
Ports 3001, 3002 and 5173 must be free before running E2E.

## Final deliverables and conclusions

### Deliverables
| Deliverable | Location |
|---|---|
| Quality-gate workflow | `.github/workflows/ci.yml` (PR #7) |
| JUnit reports (backend, frontend) | Artifact `junit-pr-<PR>-attempt-<n>` |
| Playwright reports (HTML, JSON, traces) | Artifact `playwright-pr-<PR>-attempt-<n>` |
| Execution Summary | Run summary page of every execution |
| Branch protection on `main` | Repository settings (`checks`, `e2e` required, no bypass) |
| Merge-blocking evidence | PR #8, run 50081451695 |
| Recovery evidence | PR #8, run 50082067689 |
| This document | `docs/bootcamp/module-07-quality-gates.md` |

### Conclusions
- The pipeline now produces a **readable verdict** (Execution Summary), **portable evidence**
  (JUnit, Playwright reports, 14-day artifacts) and an **enforced consequence** (required checks
  on `main`).
- The fault injection showed the full chain: a non-zero exit code failed `checks`, `needs`
  skipped `e2e` (saving the E2E cost; 27 s vs ~2 min), only one artifact was produced, and
  GitHub blocked the merge — even though every test passed.
- Recovery with `git revert` restored a green state without rewriting history, and the merge
  button was re-enabled automatically once both required checks succeeded.
- The gate's guarantee comes from **requiring both checks**; a skipped job alone is not a
  reliable blocker, and green test reports alone are not the job's verdict.
