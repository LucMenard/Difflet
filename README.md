# Difflet

A desktop client for reviewing GitHub pull requests with Claude agents, run through [Sprocket](../sprocket). A
companion to Sprocket and [Tracket](../tracket). How it is built and why: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
and [docs/adr](docs/adr).

## What it does so far

What it does:

- **The list**: your pull requests to review, your own, and the ones you reviewed that are closed, from every
  connector at once: GitHub, GitHub Enterprise, GitLab and self-hosted GitLab.
- **The pull request**: its fields and checks, the open review threads, the files and their diff.
- **Review with Sprocket**: makes a checkout of the pull request and starts a review workflow on it in Sprocket. The
  run's steps, its summary and its findings show in the pane and under the lines they point to. A finding can be
  dismissed (kept here, with a reason).
- **Explain**: ask an agent about a finding, a thread, a file, a line or the whole pull request. It only reads. The
  answer shows as it is written, follow-ups continue the same session, and the question stays with its item.
- **Your review**: *Post* a finding, or comment on any line of the diff. Comments stay drafts in Difflet, which you
  edit or remove, until you send them all with *Comment*, *Request changes* or *Approve*. *Reply* answers a thread at
  once. On GitLab each comment becomes a discussion, and there is no *Request changes*.

Without Sprocket, Difflet is a pull request client and nothing more: reviews by agents, findings and explanations
aren't shown at all.

Not yet: drag and drop, *Viewed* marks, the command palette, Fix.

## Setting it up

1. **Connectors**: Settings › Accounts. Add one per account and host: GitHub, GitHub Enterprise (your server, or
   `*.ghe.com`), GitLab or a self-hosted GitLab. Each needs a token:
   - GitHub: a fine-grained token with *Pull requests: Read and write*, *Contents: Read*, *Metadata: Read* and
     *Commit statuses: Read*, or a classic token with `repo`;
   - GitHub Enterprise: a classic token with `repo` (authorized for SAML single sign-on if your organization uses it);
   - GitLab: a personal access token with `api` (`read_api` only reads: no posting).

   Tokens are kept in Windows Credential Manager.
2. **Sprocket**: Settings › Accounts. Its address (`127.0.0.1:47821` by default). On this computer its token is found
   on its own. Sprocket needs the questions API (S3), the *Review a pull request* workflow, and for hosts other than
   github.com, S4.
3. **Repositories**: Settings › Repositories. Link each repository to its clone on this computer, with its connector.
   Checkouts go in `<clone>\.claude\worktrees\pr-<number>`.

To check a connector against the real host from a terminal (the token is read from the environment, never saved):

```powershell
$env:DIFFLET_KIND="github"; $env:DIFFLET_ADDRESS="github.example.com"; $env:DIFFLET_TOKEN="<token>"; cargo test --manifest-path src-tauri/Cargo.toml -- --ignored live --nocapture
```

## Developing

```powershell
npm install
npm run tauri dev
```

`tauri dev` builds "Difflet Dev", with its own identifier and icon, on port 1440 (Tracket uses 1420 and Sprocket
1430). `npm run dev` alone serves the interface in a browser with made-up data (`src/lib/fixtures.ts`), to look at the
screens without GitHub or Sprocket.

Checks: `npm test` (diff and context helpers), `npx tsc -b`, `npm run lint`, and in `src-tauri`: `cargo test`,
`cargo clippy --all-targets`.
