# LeafDiff reference

Everything LeafDiff does, and how to set it up. The short version is in the [README](../README.md).

## What it does


- **The list**, from every connector at once (GitHub, GitHub Enterprise, GitLab and self-hosted GitLab), in four tabs:
  *To review* (a review is asked of you), *Mine*, *All* (every open pull request of the repositories you follow: those
  linked in Settings and those of the pull requests you review or wrote) and *Done*. Pull requests are grouped by
  repository. Each row says where its pull request stands with an icon: in conflict with its base, changes requested,
  pending (waiting for a review), approved, mergeable (approved, no conflicts, CI not failing or running) or draft;
  a second icon gives its CI (passed, running, failed). Hover an icon for its name. Each repository's header counts
  its pull requests and how many stand where, with the same icons and as a bar. A click on a header folds its pull
  requests away and keeps the overview; a button folds or unfolds them all. What a host doesn't say isn't guessed:
  on GitLab only drafts and conflicts are known (its list gives neither approvals nor the pipeline), and a GitHub
  Enterprise server that refuses the question still gives the CI, with a note. *Filter* narrows the list by text,
  CI, status (where each icon is named), repository, label, author and drafts; the order is by update, creation, repository, author or CI, and decides
  which repository comes first. The tab, the filters, the order and what is folded are remembered. Ctrl B hides the
  list; Ctrl K searches it.
- **The pull request**, in two tabs:
  - *Overview*: its fields and checks, the agents' review, the open review threads;
  - *Files*: one file's diff or all of them, each file with a *Viewed* box (kept in LeafDiff only: it doesn't change the
    host's own; a file that changes is to view again).
- **Review threads**: what people said shows in full, in the Overview and under its line in the diff, with *Reply*
  right there. A resolved thread starts folded. A thread whose line the diff no longer shows (left on an older
  version, or on the file as a whole) is listed at the top of its file. Each file says how many threads are open.
- **Commenting on the diff**: click a line, or Shift+click a second one for a range within a hunk, removed lines
  included. *Suggest a change* starts from the selected lines. Comments stay drafts, shown under their lines, which you
  edit or delete.
- **Your review**: *Comment…*, *Request changes…* or *Approve…* open a dialog with the summary and your drafts, each
  ticked to send or not. *Reply* answers a thread at once. On GitLab each comment becomes a discussion, a range is
  posted on its last line, and there is no *Request changes*.
- **Review with Sprocket**: makes a checkout of the pull request and starts a review workflow on it in Sprocket. The
  run's steps, its summary and its findings show in the Overview and under the lines they point to, where *Publish*
  adds one to your review, *Talk about this* opens it in the panel, and *Dismiss* hides it (kept here).
- **Explain**: ask an agent about a finding, a thread, a file or the whole pull request in the side panel, or about
  the lines you selected with *Ask Reviewer about this*: that answer shows under the line, for you only, until you
  turn it into a comment. The agent only reads.
- **Fix**: on a finding or a review thread, *Fix* asks an agent of Sprocket to change the code in the pull request's
  checkout. You approve each of its changes in Sprocket, then read the result in LeafDiff as a diff. Nothing leaves
  your computer until you click *Push*: LeafDiff then commits the change as you, as one commit, and pushes it to the
  pull request's branch, only if that branch hasn't moved since. A change it can't show whole (a file that isn't
  text, a very long diff) isn't pushed. *Discard* drops it. Not for pull requests from a fork. It needs a workflow in Sprocket that is
  both offered on pull requests and runs what you ask, like its *Fix on a pull request* example.
- **The command palette** (Ctrl K): find a pull request, or run an action on the one that is open.
- **Drag and drop**: drag a pull request from the list, a finding or a thread by its grip, or a file from the file
  list, and drop it on what to do with it: a review workflow, *Explain*, *Approve…*, *Add to your review*,
  *Dismiss*, *Reply*, *Mark as viewed*… A drop does what the matching button does, and never posts by itself.

- **Updates**: an installed LeafDiff looks for a new version on GitHub when it starts (Settings › Updates turns that
  off, and checks on demand). A band under the title bar offers to install it; nothing is installed without a click,
  and an update is verified against a signature first.

The sidebar, the file list and the Explain panel resize by dragging their edge (or with the arrow keys).

Without Sprocket, LeafDiff is a pull request client and nothing more: reviews by agents, findings and explanations
aren't shown at all.

Not yet: automatic reviews.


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
   github.com, S4. For *Fix*, it also needs a workflow that is offered on pull requests and runs what you ask: copy
   Sprocket's `workflows/fix-a-pull-request.yaml` into its workflows folder, or tick both boxes on one of yours.
3. **Repositories**: Settings › Repositories. Link each repository to its clone on this computer, with its connector.
   Checkouts go in `<clone>\.claude\worktrees\pr-<number>`.

To check a connector against the real host from a terminal (the token is read from the environment, never saved):

```powershell
$env:LEAFDIFF_KIND="github"; $env:LEAFDIFF_ADDRESS="github.example.com"; $env:LEAFDIFF_TOKEN="<token>"; cargo test --manifest-path src-tauri/Cargo.toml -- --ignored live --nocapture
```

