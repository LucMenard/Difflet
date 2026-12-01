# PR Reviewer (working name)

A desktop client for reviewing GitHub pull requests with Claude agents, run through [Sprocket](../sprocket). A
companion to Sprocket and [Tracket](../tracket). How it is built and why: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
and [docs/adr](docs/adr).

## What it does so far

The first slice:

- **The list**: your pull requests to review, your own, and the ones you reviewed that are closed, from GitHub searches.
- **The pull request**: its fields and checks, the open review threads, the files and their diff.
- **Review with Sprocket**: makes a checkout of the pull request and starts a review workflow on it in Sprocket. The
  run's steps, its summary and its findings show in the pane and under the lines they point to. A finding can be
  dismissed (kept here, with a reason).
- **Explain**: ask an agent about a finding, a thread, a file, a line or the whole pull request. It only reads. The
  answer shows as it is written, follow-ups continue the same session, and the question stays with its item.

Not yet: posting comments and submitting a review, drag and drop, *Viewed* marks, the command palette, Fix.

## Setting it up

1. **GitHub**: Settings › Accounts. A fine-grained token for the repositories you review, with *Pull requests: Read
   and write*, *Contents: Read* and *Metadata: Read*, and *Commit statuses: Read* for checks. It is kept in Windows
   Credential Manager.
2. **Sprocket**: Settings › Accounts. Its address (`127.0.0.1:47821` by default). On this computer its token is found
   on its own. Sprocket needs the questions API (S3) and the *Review a pull request* workflow.
3. **Repositories**: Settings › Repositories. Link each repository to its clone on this computer. Checkouts go in
   `<clone>\.claude\worktrees\pr-<number>`.

## Developing

```powershell
npm install
npm run tauri dev
```

`tauri dev` builds "PR Reviewer Dev", with its own identifier and icon, on port 1440 (Tracket uses 1420 and Sprocket
1430). `npm run dev` alone serves the interface in a browser with made-up data (`src/lib/fixtures.ts`), to look at the
screens without GitHub or Sprocket.

Checks: `npm test` (diff and context helpers), `npx tsc -b`, `npm run lint`, and in `src-tauri`: `cargo test`,
`cargo clippy --all-targets`.
