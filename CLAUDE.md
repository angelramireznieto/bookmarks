# Bookmarks app

## Stack
- TypeScript everywhere. npm workspaces: `server`, `web` (root package.json).
- Server: Express + better-sqlite3 + zod, run with tsx. Entry: server/src/index.ts → createApp(db) in server/src/app.ts.
- Web: React 18 + Vite. Dev proxy /bookmarks, /health → :3001 (web/vite.config.ts).
- Vitest for unit/integration (web uses jsdom), Playwright for E2E (/tests/e2e).

## Layout
- /specs feature specs (PM-owned)
- /contracts openapi.yaml + shared types (architect-owned)
- /tasks task briefs, one file per task (format: tasks/TEMPLATE.md)
- /server backend code  /web frontend code  /tests cross-cutting tests
- Unit tests live next to the code as *.test.ts(x).

## Commands
- npm run dev | npm run test:server | npm run test:web | npm test
- npm run test:e2e (first run on a machine: npm run e2e:install)
- Env: PORT (default 3001), DB_PATH (default data.db).

## Rules
- Run the relevant tests before saying a task is done. Paste the result.
- Never change files in /contracts unless you are the architect.
- If a spec or contract is unclear, write the question to tasks/blocked.md and stop.
- Small commits with clear messages; never commit failing tests.
- Import shared types from contracts/types.ts; never redefine them locally.
- Schema changes go in server/src/db.ts and must work on existing DB files.

## Read when needed
- API shape, versions, breaking changes → contracts/openapi.yaml
- Acceptance criteria → specs/<feature>.md
- Agent roles and pipeline → .claude/agents/*.md, agents-nodes.md
- E2E setup (ports 3001/3002/5173, temp DBs, legacy fixtures) → tests/e2e/playwright.config.ts
- UI decisions → tasks/ui-decisions.md

## Not set up (don't assume)
- No linter or formatter, no CI, no Node version pinned, no server build step.
