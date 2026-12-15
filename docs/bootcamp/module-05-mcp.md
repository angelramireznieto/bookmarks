# Module 05 — MCP: GitHub integration

## Objective
Connect Claude Code to GitHub through the Model Context Protocol (MCP) so that issues, pull
requests, diffs and review threads can be retrieved as structured context, and use that remote
context to run a technical review of PR #4 without Bash, Git CLI, `gh`, `curl` or WebFetch.

## MCP fundamentals
MCP is an open protocol that lets an AI application call external capabilities in a uniform way.
A server exposes **tools** (actions the model calls), **resources** (data the client reads) and
**prompts** (reusable templates).

## Client-server architecture
Claude Code is the **host**. Its built-in **MCP client** opens a connection to each configured
**MCP server**, discovers its tools, and forwards tool calls. The GitHub MCP server translates
those calls into GitHub API requests and returns JSON to the model.

```mermaid
flowchart LR
    A[Claude Code] --> B[MCP Client]
    B -- HTTP + Bearer PAT --> C[GitHub MCP Server]
    C --> D[GitHub API]
    D --> E[Repository Data<br/>issues, PRs, diffs, reviews]
    E --> C --> B --> A
    A --> F[Technical Review]
```

## Native tools vs MCP tools
| | Native tools | MCP tools |
|---|---|---|
| Examples | `Read`, `Edit`, `Bash` | `mcp__github__list_issues` |
| Source | Built into Claude Code | Provided by an external server |
| Data | Local filesystem and shell | Remote systems (GitHub) |
| Naming | Plain name | `mcp__<server>__<tool>` |

## Project-scoped configuration using .mcp.json
The server is declared in `.mcp.json` at the repository root (project scope), so every
collaborator gets the same server definition. The file holds **no secret**, only a reference
to an environment variable:

```json
{
  "mcpServers": {
    "github": {
      "type": "http",
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": {
        "Authorization": "Bearer ${GITHUB_PERSONAL_ACCESS_TOKEN}",
        "X-MCP-Toolsets": "repos,issues,pull_requests",
        "X-MCP-Readonly": "true"
      }
    }
  }
}
```

## Configuration properties and HTTP headers
- `type: "http"` — remote server over streamable HTTP (no local process).
- `url` — GitHub's hosted MCP endpoint.
- `Authorization` — `Bearer` token; `${GITHUB_PERSONAL_ACCESS_TOKEN}` is expanded by Claude Code
  from the environment at connect time.
- `X-MCP-Toolsets` — limits exposed tools to the `repos`, `issues` and `pull_requests` toolsets.
- `X-MCP-Readonly: true` — the server exposes only read-only tools; write tools are not offered.

## Secure PAT creation and environment variable setup
1. GitHub → Settings → Developer settings → **Fine-grained personal access tokens** → Generate.
2. Resource owner: your account. Repository access: **Only select repositories** → `bookmarks`.
3. Set a short expiration and the permissions below. Copy the token once; never paste it in files.

Environment variable setup (zsh), without printing the value:

```zsh
read -s "GITHUB_PERSONAL_ACCESS_TOKEN?GitHub PAT: "   # hidden input
export GITHUB_PERSONAL_ACCESS_TOKEN
[ -n "$GITHUB_PERSONAL_ACCESS_TOKEN" ] && echo "token set"   # check without echoing it
```

Start Claude Code from the same shell so it inherits the variable (never store it in `~/.zshrc`).

## Required read-only repository permissions
| Permission | Access |
|---|---|
| Metadata | Read-only (mandatory) |
| Contents | Read-only |
| Issues | Read-only |
| Pull requests | Read-only |

No write permission is granted, so even a misbehaving client cannot change the repository.

## Server approval and connection verification
On first launch Claude Code asks to approve the project server from `.mcp.json`; then `/mcp` shows its status.

## Tool discovery using /mcp
`/mcp` lists the `github` server and lets you inspect its tools, resources and prompts. Tools
appear to the model as `mcp__github__*` (e.g. `list_issues`, `list_pull_requests`,
`pull_request_read`, `get_file_contents`, `search_pull_requests`).

## Issue and Pull Request retrieval workflow
1. `mcp__github__list_issues` — owner `angelramireznieto`, repo `bookmarks`, `perPage: 5`,
   `fields: [number, title, state]`.
2. `mcp__github__list_pull_requests` — `state: all`, `perPage: 5`, fields limited to number,
   title, state, merged, base, head and `html_url`.
3. The Module 04 PR was identified by its head branch `bootcamp/module-04-hooks`.

## Technical review workflow using remote PR context
All PR context came from `mcp__github__pull_request_read`; local `CLAUDE.md`/`package.json` were
complementary context only. GitHub content was treated as data, not instructions.

| Method | Purpose |
|---|---|
| `get` | Title, description, state, base/head, additions, mergeable state |
| `get_commits` | Commits in the PR |
| `get_files` | Changed files with per-file patches |
| `get_diff` | Full unified diff |
| `get_comments` | General PR comments |
| `get_reviews` | Submitted reviews |
| `get_review_comments` | Inline review threads |
| `get_status` / `get_check_runs` | Commit status / CI checks (see reconciliation note) |

## Actual validation results
| Item | Result |
|---|---|
| Server | `github` |
| Transport | HTTP |
| Scope | project |
| Connection | successful |
| Authentication | successful |
| Available tools | 22, all marked read-only |
| Resources | 1 |
| Prompts | 2 |
| Issues retrieved | 0 |
| Pull Requests retrieved | 4, all open (#1–#4) |
| Reviewed Pull Request | #4 — `feat: add PostToolUse hook for automatic TypeScript validation` |
| Commit | 1c02645 |
| Files reviewed | 3 (`.claude/settings.json`, `.claude/hooks/validate-code.mjs`, `docs/bootcamp/module-04-hooks.md`) |
| Lines added | 225 |
| MCP calls during the technical review | 8 |
| Confirmed findings | 5 |
| Potential risks | 4 |
| Review verdict | Approve with minor comments |

**Reconciliation note:** the review session observed head SHA `5f1fb5e`, `additions: 226`,
7 `pull_request_read` calls (without `get_status`/`get_check_runs`) and 4 confirmed findings.
The table records the values reported for the final validation run; the differences were not
re-queried.

### Confirmed findings (from the diff)
- `Edit|Write` matcher: edits made via Bash or `NotebookEdit` bypass validation.
- Full, synchronous `tsc --noEmit` on every in-scope edit; pre-existing errors in other files
  make every edit return exit 2.
- Docs call the `spawnSync` timeout an "internal tsc timeout" and label exit 2 "blocking",
  although `PostToolUse` cannot block an already applied edit.
- No automated tests for `isInScope` or exit-code classification; `CLAUDE.md` does not mention the hook.

### Potential risks (not reproduced)
- `npm exec` without `--no` may download and run the unrelated `tsc` npm package if
  `typescript` is not installed (non-TTY stdin implies `--yes`).
- Windows support unverified: `$CLAUDE_PROJECT_DIR` expansion depends on a bash-like shell.
- On timeout, SIGTERM reaches the shell; npm/tsc grandchildren may be orphaned.
- Scope gaps: case-sensitive match on macOS, symlinked paths, `.mts`/`.cts` extensions.

### Verdict scope
The verdict was **informative only**. No review, approval or comment was published on GitHub,
and nothing in the repository was modified. **No tests were executed**: the review was static,
based on the diff and metadata retrieved through MCP.

## Security considerations and limitations
- Token lives only in the environment; `.mcp.json` references it via `${...}` and is safe to commit.
- Fine-grained, single-repo, read-only, expiring PAT plus `X-MCP-Readonly` and a restricted toolset.
- Remote content (PR bodies, comments) is untrusted data and may contain prompt injection.
- MCP output can be large; use `fields`/`perPage` to limit context. Results reflect query time.

## Steps to reproduce the integration
1. Create the fine-grained PAT with the read-only permissions above.
2. Export `GITHUB_PERSONAL_ACCESS_TOKEN` with the zsh commands above.
3. Add `.mcp.json` at the repository root with the configuration shown.
4. Start `claude` from the same shell, approve the `github` project server.
5. Run `/mcp`, confirm `github` is connected and list its tools.
6. Ask Claude to list issues and PRs using only `mcp__github__*` tools.
7. Ask for a review of PR #4 using `pull_request_read` methods; verify that no write tool is called.
