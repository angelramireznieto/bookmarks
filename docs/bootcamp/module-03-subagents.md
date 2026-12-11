# Module 03: Subagents case study

## Objective
Have specialized subagents review a code change and turn one finding into a regression test. Each subagent works in its own context, and the main session only coordinates.

## Roles and tools
| Role | Definition | Tools | Model | Responsibility |
|------|------------|-------|-------|----------------|
| Main session | Claude Code | All tools (permission mode applies) | — | Delegates work, picks the finding, relays results |
| code-reviewer | `.claude/agents/code-reviewer.md` | Read, Grep, Glob, Bash | sonnet | Read-only analysis that returns a numbered findings table |
| test-engineer | `.claude/agents/test-engineer.md` | Read, Write, Edit, Bash, Grep, Glob | sonnet | Writes regression tests only, never application code |

## Constraints
- code-reviewer is strictly read-only: it ran no tests and modified no files.
- test-engineer only creates or edits `*.test.ts(x)` and `/tests` files. It never weakens existing tests, never delegates, and never commits.
- The main session did not analyze the code itself, invoked no other agents, and made no commits.

## Isolated context
Each subagent starts with an empty context. It receives only the prompt written by the main session and returns only a final report. The main session never reads the subagents' transcripts. The findings table is the only thing passed between the two agents.

## Reused Skill
code-reviewer preloads the `code-change-analysis` skill through `skills:` in its frontmatter. The skill sets a fixed report layout: change sources, affected components, risks, recommended tests, items not verified, and findings.

## Controlled defect
An uncommitted one-line change in `web/src/search.ts:20` makes client-side search ignore the URL fragment:
```diff
-foldAscii(bookmark.url)
+foldAscii(bookmark.url.split("#")[0])
```
This contradicts `contracts/openapi.yaml:113-114` and `specs/search.md` (D21, lines 35, 116 and 243), which require search over the full stored URL with `#` treated literally.

## Real findings (code-reviewer, base `HEAD` = 7fe73f3)
| ID | Severity | Location | Defect |
|----|----------|----------|--------|
| F1 | High | web/src/search.ts:20 | `matchesSearch` strips the `#fragment` before comparing, which breaks the contract and spec |
| F2 | High | web/src/search.ts:13,20 vs server/src/bookmarks.ts:193 | Client and server disagree on fragment-only matches |
| F3 | Medium | web/src/search.test.ts | No test uses a URL that contains `#` |

## Handing the finding over
The main session took only F1 and passed its row to test-engineer unchanged, in the format that test-engineer's config expects. That format is the findings table plus the related spec and contract.

## Severity normalization
None was needed. code-reviewer reported `High`, and test-engineer accepts Critical, High, Medium and Low (it must cover every finding of High or above). F1 kept its original severity.

## Generated test
File: `web/src/search.test.ts:94`, added inside the existing `describe`.
```ts
it("F1: matches against the full stored url, including the #fragment, with # literal", () => {
  const b = bm("T", "https://a.com/p#intro");
  expect(matchesSearch(b, "intro")).toBe(true);
  expect(matchesSearch(b, "#intro")).toBe(true);
  expect(matchesSearch(b, "p#intro")).toBe(true);
});
```

## RED (real test-engineer result, `npm run test:web`)
```
 × matchesSearch (D26: the server's search rules) > F1: ... → expected false to be true
 Test Files  1 failed | 2 passed (3)
      Tests  1 failed | 177 passed (178)
```
Status: fails, so the defect is confirmed. The first assertion (`"intro"`) failed at `search.test.ts:96`.

## GREEN
We restored `web/src/search.ts` to its `HEAD` version, which removes the injected defect, and kept `web/src/search.test.ts` as a permanent regression test. Result: **178 passed, 0 failed, 7.10 seconds**.

## Sequence
```mermaid
sequenceDiagram
    actor U as User
    participant M as Main session
    participant CR as code-reviewer
    participant TE as test-engineer
    U->>M: Analyze changes vs HEAD
    M->>CR: Delegate (isolated context)
    CR->>CR: code-change-analysis skill, git diff HEAD
    CR-->>M: Findings F1, F2, F3
    M-->>U: Full findings table
    U->>M: Delegate F1 only
    M->>TE: F1 row + spec + contract
    TE->>TE: Add test, npm run test:web
    TE-->>M: RED: 1 failed, 177 passed
    M-->>U: Test and real output
    U->>U: Restore search.ts
    Note over U: GREEN: 178 passed, 0 failed
```

## Limitations
- The server suite (`npm run test:server`) and E2E suite (`npm run test:e2e`) were not run.
- F2 and F3 got no tests of their own. F3 is partly covered by the F1 test.
- The tool and behavior limits in agent files and prompts are instructions to the model, not a security sandbox. Real enforcement comes only from the `tools:` allowlist and Claude Code's permission settings, and even Bash access gives an agent broad capabilities.
