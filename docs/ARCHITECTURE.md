# LeafDiff: architecture

The app helps you review GitHub pull requests. It is the second companion to
[Sprocket](../../sprocket), next to [Tracket](../../tracket). Tracket is the Jira client, and LeafDiff is the
pull request client. Sprocket runs the agents for both.

From LeafDiff you can:

- read a pull request: its files, its diff, its checks and the comments people left;
- have Sprocket's agents **review** it, and see their findings on the lines they point to;
- **explain** a finding, a comment, a line or a file: ask a quick question on the side, with the code at hand, and
  keep the answer next to the item it is about;
- post the findings you agree with as review comments, then approve or request changes.

Fixing a finding or a comment with an agent comes after the first slice.

The targeted UI is the canvas "Task & Agent Tracker" (<https://claude.ai/artifact/S7Nf5NYeo2puioSakzyojM>), page
*V3 · Final UI (A2)*, boards *Difflet · …* (before 2026-12-04: page V2, boards *PR Reviewer: …*). This document says
what we build first and how.

**The V3 look** (2026-12-04): floating panels on a ground, in the canvas's green-tinted greys (`index.css` maps its
tokens, `--ground`, `--panel`, `--raise`, `--t-*`, onto shadcn's, so components follow). The window's own bar is the
canvas's top bar: the screen (Reviews), the search that opens the palette, Settings, who is signed in, and the window's
buttons. With no pull request open, Reviews takes the width and shows a **board** (or the list, in Settings ›
Appearance). The canvas sorts the board by what agents do (to review, agents reviewing, needs your decision,
blocked); nothing lists Sprocket's runs across pull requests, so its columns come from the host instead (`laneOf` in
`src/lib/listing.ts`): To review, Changes requested, Approved, Blocked (conflicts or CI failing), and Closed when the
tab has some. The pull request's pane has the list toggle and a close button that goes back to the board; the run's
steps are lit bars; *Approve…* leads the bar at the bottom.

**Status:** built so far: connectors (GitHub, GitHub Enterprise, GitLab), the list, the pull request pane with its
Overview and Files tabs, Review, Explain, commenting on the diff and submitting a review, the command palette, drag
and drop, Fix, updates from inside the app (the releases on GitHub, signed: see Releasing in the README). Not built:
automatic reviews. The list has run against a real GitHub Enterprise; the rest only against
made-up data.

## Decisions (2026-11-30)

| Topic | Decision |
| --- | --- |
| Shell | Tauri 2 (Rust) + React 19 + TypeScript, the same stack as Tracket and Sprocket (Vite, Tailwind, shadcn, Zustand, TanStack Query). |
| Code hosts | Connectors (2026-12-01, [ADR 0002](adr/0002-connectors-for-several-hosts.md)): GitHub, GitHub Enterprise, GitLab and self-hosted GitLab, several at once, each with its own token in Credential Manager. Only the Rust side reads them. |
| Agents | All agent work goes through Sprocket's loopback API, as Tracket's does. LeafDiff has no agent runtime of its own. |
| GitHub writes | Only LeafDiff writes to GitHub, and only when you click. Agents in the first slice get no MCP servers, and any shell command beyond reading git waits for your approval in Sprocket. Fix keeps to it (2026-12-02): its agent changes files, and LeafDiff pushes. |
| First slice | The PR list, the review pane, **Review** (a Sprocket workflow on the PR) and **Explain** (a quick question). |
| Sprocket changes | Three staged pull requests on Sprocket (see [Changes to Sprocket](#changes-to-sprocket)). |
| Platform | Windows only, like the other two apps. |

## The words we use

- **Pull request**, or PR: `owner/repo#412`. It has a head (branch and commit) and a base.
- **Review**: a Sprocket run of a review workflow on one PR, at one head commit. A PR can have several reviews. The app
  shows the latest and says when the PR has new commits since.
- **Finding**: what a reviewer agent reports. It has a severity (High, Medium, Low), a title, a place (file, line or
  range, or the whole PR) and a body, and sometimes a suggested change.
- **Thread**: a review comment a person left on GitHub, with its replies.
- **Item**: a finding or a thread. Both get the same actions: *Explain*, *Fix*, *Post* (for a finding) or *Reply*
  (for a thread), and *Dismiss*.
- **Fix**: an agent's change to the checkout for one item, waiting for you to push or discard it. One at a time per
  PR.
- **Question**: one quick read-only exchange with an agent about an item, a line, a file or the whole PR. It is not a
  run: no steps, no approvals. You can ask follow-ups, which continue the same agent session.
- **Checkout**: the local folder where agents read the PR's code: a git worktree of the repository at the PR's head.
- **Your review**: the comments you chose to post, kept as drafts in LeafDiff until you submit them all at once with
  Approve, Request changes or Comment.

## Components

```
 ┌─────────────────────── LeafDiff (new) ──────────────────────┐
 │ React UI ──invoke──> Rust                                   │
 │                       ├─ GitHub client (PAT in keychain) ───┼──> api.github.com
 │                       ├─ checkouts (git worktree)           │
 │                       ├─ SQLite: item state, questions      │
 │                       └─ Sprocket client ───────────────────┼──┐ HTTP 127.0.0.1:47821
 └─────────────────────────────────────────────────────────────┘  │ Authorization: Bearer <token>
                                                                  ▼
 ┌─────────────────────── Sprocket (existing) ───────────────────────┐
 │ Rust core: engine, runs, findings, questions, HTTP API            │
 │   └─ Agent host (Node): Agent SDK sessions in the checkout        │
 └───────────────────────────────────────────────────────────────────┘
```

Tracket and LeafDiff don't talk to each other in the first slice. A PR links to a Jira ticket by the key in its
branch or title, and "Open in Tracket" comes later.

### Rust side (`src-tauri`)

The interface makes no network calls. Every GitHub and Sprocket call goes through Rust commands, so the CSP stays
closed and neither token reaches the WebView.

- **GitHub client** (`reqwest`). It uses REST for PRs, files, diffs, checks and reviews, and GraphQL for review
  threads (REST doesn't say whether a thread is resolved).
  - The token is a fine-grained PAT, kept under `com.leafdiff.app` / `connector:<id>`. It needs *Pull requests: read and
    write*, *Contents: read* and *Metadata: read*, on the repositories you choose. For checks, GitHub's docs disagree
    on whether a fine-grained token can read the Checks API. If it can't, the app reads the head commit's
    `statusCheckRollup` over GraphQL, with *Commit statuses: read*. We settle this on the first real call.
  - A fine-grained token covers the repositories of one owner (you or one organization). So the tabs show PRs from
    that owner only. Repositories under several organizations would need one token each, which comes later if needed.
  - Three of the list's tabs are GitHub searches (`GET /search/issues`, read page after page up to 300, with the
    host's total): *To review* is `review-requested:@me`, *Mine* is `author:@me`, *Done* is PRs you reviewed that are
    now closed. They give each PR's labels. *All* is not a search: it asks each followed repository for its open pull
    requests (`GET /repos/{o}/{r}/pulls?state=open`), which is exact, the same on every Enterprise version, and outside
    the search's rate limit (30 a minute). The followed repositories are those linked in Settings and those of the
    PRs in *To review* and *Mine*; never those *All* itself found.
  - CI status, reviews and conflicts aren't in those answers. They are asked apart (`pr_checks`), for the open PRs
    listed, in one GraphQL call per 40, each PR under an alias: `statusCheckRollup`, `reviewDecision` with
    `latestReviews` (the fields the pane's own query asks for), and `mergeable`. What the reviews add up to is worked
    out in one place (`review_of` in `github.rs`): GitHub's decision when it has one, else the reviewers' latest
    reviews, since the decision can be null where no review is required. A server that refuses that query is asked for
    the checks alone, as before reviews were asked for, and the answer says so (`reviews: false`): the rows keep
    their CI and a note says review state isn't shown. When the host refuses both, the rows show neither and a note
    says why, and the list stays. `mergeable` is worked out by GitHub after it is first asked (`UNKNOWN` until then):
    the state is asked again after a few seconds, twice at most, rather than two minutes later. Never checked
    against a real host: run the live check in the README, which prints what the host gives.
  - GitLab's list doesn't give the pipeline (only a merge request read alone does) nor approvals (a call per merge
    request), so its rows show neither; it does say `has_conflicts`, and only a plain `true` is read as a conflict.
  - *Agents* (the PRs that have a Sprocket review) isn't built: Sprocket has no call that lists them.
  - The *Viewed* mark per file exists only in GraphQL (`markFileAsViewed`, `unmarkFileAsViewed`).
  - Responses are cached in memory with their ETag, so polling a PR costs little against the rate limit.
- **Sprocket client.** A copy of Tracket's `src-tauri/src/sprocket.rs`: sign in with the token Sprocket keeps in the
  keychain (`sprocket` / `api-token`), `http://` for loopback only, and `https://` everywhere else.
- **Checkouts.** Agents need the PR's code on disk. Settings › Repositories maps each GitHub repository to a local
  clone. For a PR, the app makes or updates a worktree at `<clone>/.claude/worktrees/pr-<number>`:
  - `git fetch origin pull/<number>/head`, then a worktree on a detached HEAD at that commit;
  - the base branch fetched too, as `origin/<baseRef>`, which is what Sprocket tells agents to diff against
    (`git diff origin/<baseRef>...HEAD`);
  - made again at the new head when the PR has moved, unless an agent is working in it;
  - never touched when it has changes git doesn't know about (the same rule as Tracket's Start working), and then
    not given to a review or a fix either;
  - with git's hooks off for every command (see [Fix](#fix)).

  A detached HEAD is enough for Fix too: its commit is made on it and pushed as `HEAD:refs/heads/<headRef>`. A PR
  from a fork has its branch in another repository, which `origin` isn't: Fix is refused there.
- **SQLite** (`rusqlite`). It keeps what is ours: your draft comments, items you dismissed (with a reason), which
  finding became which GitHub comment, the questions and their answers, the repository mapping. Findings themselves stay in Sprocket.

### UI (`src`)

The screens follow the canvas:

1. **The list** on the left: tabs *To review*, *Mine*, *All*, *Done*; per PR its reference, title, CI status, author
   and labels (a colour dot on a plain chip, so any colour reads in both themes). *Filter* unfolds a panel (text, CI,
   status, repository, label, author, hide drafts) whose choices come from what the list holds; an order menu sits next to it.
   Filtering and ordering happen here, on what was read: when the host has more than was read, or when filters hide
   rows, a note under the tools says so, with *Clear*. The rows are grouped by repository (`groupList` in
   `src/lib/listing.ts`), after filtering and ordering: a group holds what the filters left, in the list's order, and
   groups come in the order of their first row, so the order chosen decides which repository is on top. Each PR
   stands in one place (`standingOf`): conflicts, changes requested, pending, approved, mergeable, draft, or unknown;
   merged or closed in *Done*. Mergeable is worked out here, never GitHub's `mergeable` shown under that name:
   approved, said to merge cleanly, and no check failing or running. Unknown is its own value (GitLab, a server that
   gave the checks only, a PR past the limit asked about, an answer not there yet) and is never shown as pending. A
   row says its standing with an icon, and its CI with a second one; each icon is named for a screen reader and on
   hover, and each standing has its own shape, since three of them are red. A group's header is its overview: its
   count ("3 of 18" when filters hide some), how many stand where and what their CI says, as the same icons with
   counts, then a bar of the standings in which what nothing is known of is the grey rest. A repository nothing is
   known of has no bar, and while a connector's state is being read the bar is a placeholder. The header's label
   reads the whole overview as one sentence. A header folds its rows; what is folded is remembered with the tab, the
   filters and the order (`src/lib/listPrefs.ts`). The panel's *Status* filter keeps the PRs that stand in any of
   the places chosen; it names each icon, which makes it the list's legend. Not built: the branch a pull request goes
   into. The canvas's per-PR agent state (*Reviewing*, *Needs you*) and
   its *Agents* tab aren't built.
2. **The PR pane** (reworked on the canvas's second version):
   - the header: title, branch, *Review with Sprocket*, *Open in the browser*, *Refresh*, then two tabs;
   - **Overview**: the fields (author, checks, size, reviewers), **Agent review** (the run's steps as chips, the
     summary, the findings with *Explain*, *Post* and *Dismiss*) and **Conversation**, as on the V3 canvas: in time
     order, the comments on the pull request as a whole (a badge says *Author*, *Reviewer* or *Agent* for an app or a
     bot), the reviews sent, what was done (commits, merged, a review asked for; Sprocket's reviews from its runs; the
     head commit's CI last, as it stands now) and the review threads in full, each with *Reply*, *Resolve
     conversation* or *Unresolve*, and *Show in Files*. *All* or *Unresolved* (the open threads alone). *Quote* puts
     what someone wrote ahead of your comment or reply, as a Markdown quote. *Leave a comment…* posts at once on the
     pull request, outside your pending review;
   - **Files**: the file list, then *One file* or *All files* (each file folds, and has a *Viewed* box). A line of
     the diff is a button: a click selects it, Shift+click selects a range within its hunk, removed lines included,
     and a comment box opens under the last line with *Suggest a change*, *Ask Reviewer about this* and *Add comment*.
     Under a line sit the agent's findings (*Publish*, *Talk about this*, *Dismiss*), people's threads, your pending
     comments (*Edit*, *Delete*) and the agent's answer to you (*Turn into comment*, *Ask more*, *Hide*).
     A thread is the same card as in the Overview (`ThreadCard`): every comment, *Explain*, *Reply*, *Resolve*; a resolved one
     starts folded. A thread on the base side of an unchanged line sits under that line. A thread with no line in
     this diff (GitHub gives an outdated thread no line; GitLab keeps the old number, which would point at other
     code, so an outdated thread is never placed by it) goes in a group at the top of its file, with the line it
     was left on when the host says it (`originalLine`, GitHub only, not asked from an older Enterprise server);
   - **Your review**, under both tabs: the count of comments ready, then *Comment…*, *Request changes…* or
     *Approve…*, which open the submit dialog (verdict, summary, your comments each ticked or not).

   Where it departs from the canvas, on purpose: *Publish* adds a finding to your review instead of posting it at
   once; the dialog lists only comments you drafted, never findings you didn't open; the summary starts empty (no
   agent drafts one); *Viewed* is kept in LeafDiff (GitLab has no API for it), by a mark of the file's diff, so a file
   that changes is to view again.
3. **The question panel**: it opens on the side when you explain something. It shows the item, the answer as it
   comes, and a box for follow-ups. Questions stay attached to their item. A question about lines of the diff is
   answered under the line instead, for you only.
4. **The layout**: the title bar's button or Ctrl B hides the sidebar; the sidebar, the file list and the question
   panel resize by dragging their edge or with the arrow keys; the widths are kept in the window's storage.
5. **The command palette** (Ctrl K): the pull requests of the lists, and actions on the open one (review workflows,
   explain, submit, tabs, open in the browser).
6. **Drag and drop**: dragging a PR's row, or the grip of a finding or a thread, or a file's row, shows the canvas's
   overlay of targets (`features/drag`). It keeps only the targets LeafDiff can do:

   | Dragged | Targets | Later |
   | --- | --- | --- |
   | A PR | The review workflows Sprocket offers for PRs, *Explain*, *Comment…*, *Approve…*, *Request changes…*, *Open in the browser* | *Request a reviewer*, *Link to Jira ticket* |
   | A finding | *Explain it*, *Ask an agent to fix it*, *Add to your review*, *Show in the diff*, *Dismiss* (or *Restore*) | *Find it elsewhere*, *Create Jira ticket* |
   | A thread | *Explain it*, *Ask an agent to fix it*, *Reply*, *Open in the browser* | |
   | A file | *Explain this file*, *Mark as viewed* (or not viewed) | *Review only this file*, *Write tests for it*, *Ask the code owner* |

   Every action is also a button or a menu entry. Dragging is a shortcut, never the only way.

   - A drop never posts: the decisions open the submit dialog, *Reply* opens its box, a finding goes to your drafts,
     and the fix target opens the form that asks before a fix starts.
   - The targets of a finding, a thread or a file are made where it is picked up, from the handlers of its buttons,
     so a drop does what the button does (a target that can't be used is shown dimmed, with the reason). A PR's are
     worked out while it is dragged: the workflows are asked from Sprocket then.
   - A PR dropped on a workflow opens it and leaves a request that its *Review with Sprocket* button takes once,
     after asking Sprocket at that moment whether a review is running (the runs are otherwise read again every
     minute): it starts under the same rules as a click, says why when it doesn't, and is forgotten after 20 seconds
     or when another PR is picked.
   - What Sprocket offers is absent from the overlay when Sprocket is away.
   - The page changes right after `dragstart`, not in it (Chromium would cancel the drag), and the overlay shows
     after 150 ms, so a slip of the mouse on a click shows nothing. It closes on the source's `dragend`, and on the
     window's, on Esc or on a press, should the source be gone by then.
7. **Settings**: connectors, Sprocket sign-in, repository mapping, the default review and fix workflows, updates.

## How the first slice works

### Review

1. You click *Review with Sprocket*, or drop the PR on a workflow.
2. LeafDiff makes or updates the checkout.
3. It starts the run: `POST /v1/runs` with the workflow, the PR as subject (`pullRequest: {repo, number, title, url,
   headSha, baseRef}`), the checkout folder, and `startedBy` as `Difflet: <your name>` (Sprocket shows "Started
   from Difflet" for it: the prefix is the app's old name until Sprocket knows LeafDiff).
4. While a review runs and its PR is open, it polls `GET /v1/runs?pr=owner%2Frepo%23412` every few seconds, and
   `GET /v1/runs/{id}/findings` when its `findingCount` changes (lists of runs carry only the count).
5. Findings show in the pane and in the diff. A finding whose line is no longer in the diff (the PR moved on) is shown
   as *outdated*, as GitHub does with comments.

Sprocket ships a workflow for this, *Review a pull request*, offered for PRs (part of S2). Its `code-reviewer` and
`security-reviewer` steps run in parallel and report findings. A last step writes the paragraph at the top: no agent
type does that today, so S2 adds a small `summarizer` (Read only, a cheap model).

What keeps the reviewers from writing to the PR:

- Their agent types have `mcp: []`, so a GitHub MCP server the user has set up isn't loaded.
- They have `Bash`, which they need for `git diff`, `git log` and `git show`. With `ask: before-writes`, every `Bash`
  call is a tool ask today, and a review would stop at each one. S1 lets an agent type allow a short list of read-only
  git commands without asking. Any other command, `gh pr comment` or `git push` included, still waits for your
  approval in Sprocket.

### Explain

1. You click *Explain* on an item, a diff line or a file, or drop it on *Explain it*, and you can add your own
   question ("why is this a problem here?").
2. LeafDiff makes sure the checkout exists, then calls `POST /v1/questions` with:
   - the context it builds: the item, its diff hunk, the file path and line, the PR's title and description;
   - your question, or by default "Explain what this is about, why it matters here, and how it could be fixed";
   - the folder, and the PR as subject.
3. It polls `GET /v1/questions/{id}` and shows the answer as it grows. A follow-up is
   `POST /v1/questions/{id}/follow-ups`, which continues the same agent session.
4. The question and its answers are saved with the item, so you don't pay for the same explanation twice.

An explanation never changes a file. Sprocket runs it with read-only tools whatever the agent type allows (see S3).

### Fix

Built on 2026-12-02. The canvas has Builder push a commit to the PR's branch by itself; here the agent changes files
and you push, so that only LeafDiff writes to the host, and only on a click.

1. *Fix* on a finding or a thread (or its grip dropped on *Ask an agent to fix it*) opens a form: what you may add
   for the agent, and *Start the fix*. A fix costs money and changes the checkout, so nothing starts by the click on
   *Fix* alone.
2. LeafDiff's Rust side (`fix.rs`) refuses unless: no fix is kept for this PR, Sprocket says no run is going on it,
   the host says the PR is open, not from a fork, and still at the commit the interface shows. It then brings the
   checkout to that commit (it must have no change of its own), keeps the fix in `fixes` (the PR, the commit it
   starts from, the item), and starts the run: `POST /v1/runs` with the workflow, the PR, the folder and `request`
   (the finding with its place and text, or the thread's comments, then what you added).
3. The workflow is Sprocket's: any workflow that is both offered on PRs and runs what it is asked
   (`offerForPullRequests` and `forRequests`), the one chosen in Settings or the first. Sprocket ships *Fix on a
   pull request*: the `fixer` changes files and is told not to commit, push or run the code. On a PR every change and
   every command waits for your approval in Sprocket (S1), and the Fix card says so with *Open in Sprocket*. Without
   such a workflow there is no *Fix* button.
4. A fix is a run on the PR like a review, told apart by its `request`. The latest review is the latest run without
   one; an agent working (`busy`) is any run going. While a fix is kept, no review and no other fix starts on the PR:
   a review would read the agent's change as the PR's code.
5. Once the run has ended (passed, failed or stopped), the Fix card reads the change: `git add --intent-to-add`, then
   `git diff <the commit it started from>`, so new files and what the agent committed anyway are in it. Nothing is
   hidden or run for it: `--text` (a `.gitattributes` of the PR can't have a file shown as "binary"),
   `--no-ext-diff`, `--no-textconv`. You get the files, the diff, what the agent says (as its word, not checked), and
   a commit message to edit. A change that can't be shown whole is said to be so, and can't be pushed from here:
   content that isn't text, a repository inside the repository, a diff past 300 000 characters.
6. *Push* asks once more, then: Sprocket must say no run is going, the host that the PR is still open, not from a
   fork and at the commit the fix started from; `origin` must have one address and no other one to push to; and the
   change must still be the one shown (its mark, a hash of the whole diff, is computed again). Then:
   - `git add --all`, `git reset --soft <that commit>`, `git commit` as you: one commit of yours on the commit the
     fix started from. Commits the agent made itself are folded into it, so none of its history is pushed (a file
     added then removed, a merge).
   - `git push --force-with-lease=refs/heads/<headRef>:<that commit> origin HEAD:refs/heads/<headRef>`: the host takes
     it only while the branch is exactly at that commit. So it adds one commit to the PR's branch, and can neither
     make a branch nor move one someone else pushed to. No tags, no submodules.
   - The branch's name is checked like the base's (letters, digits, `-_./`), or Fix is refused.
   The fix is then forgotten, and the pane reads the PR again: it has a new commit, and the findings made before it
   show as outdated.
7. *Discard* asks once, then puts the checkout back on the commit the fix started from (`git reset --hard`,
   `git clean -ffdx`: ignored files and nested repositories too, which no `status` would ever show) and forgets the
   fix.

What holds it together, in `fix.rs` and `checkout.rs`:

- **No hook of the repository runs.** Every git command of the app goes through `checkout::git`, which sets
  `core.hooksPath` to an empty folder of LeafDiff's (checked to be empty each time) and `core.fsmonitor=false`. A clone
  whose hooks are a tracked folder (husky) would otherwise run the PR author's script as you, on a `status`, a
  `checkout` or a `commit`. This covers the checkouts made for reviews and questions too. Cost: a repository that
  uploads Git LFS objects from its `pre-push` hook doesn't upload them for a fix.
- **The checkout is the PR's own.** Before any command in it: registered as a worktree of the clone, the folder itself
  under `.claude/worktrees` (not a link elsewhere), with its `.git` file, and where git finds its work tree. Without
  that, a checkout whose `.git` file is gone would send `git reset --hard` to your clone.
- **One step at a time per PR** (`fix::Working`): starting a review, starting a fix, pushing and discarding each claim
  the PR from their first look to their last call, so two can't both find the way clear.
- **A run is going unless Sprocket says it ended** (passed, failed, cancelled, interrupted): a state this app
  doesn't know counts as going.
- **A fork unless the host says it isn't**: a missing answer counts as a fork.
- **A checkout with changes of its own is never read as the PR's code**: `prepare` refuses it for a review or a fix,
  even when it is already at the head.
- **Relied on, not checked here:** Sprocket keeps the agent's writes to what you approve. What an agent writes
  outside the checkout (the clone's git configuration, say) is neither shown nor undone by LeafDiff.
- **Not covered:** a run started on the PR from Sprocket's own window between LeafDiff's last look and its push; file
  names with odd characters, shown as git quotes them.

### Post and submit

Built on 2026-12-01.

- *Post* adds the finding to your drafts, on its line, with its title and body as the comment; its suggested change
  only if you tick it. A comment can also be drafted on any line of the diff. Drafts stay in LeafDiff's SQLite (keyed
  by host and path), so you can edit or remove one, and nobody sees them yet.
- *Your review*, under the files, lists the drafts and the review's text. *Comment*, *Request changes* and *Approve*
  ask you to confirm, then send:
  - on GitHub, one call, `POST /repos/{o}/{r}/pulls/{n}/reviews` with `commit_id`, `event`, `body` and `comments`, so
    all of them go or none;
  - on GitLab, a discussion per draft (anchored with the merge request's `diff_refs`), then a note for the text, then
    `POST …/approve` with the head commit. A draft is removed as soon as it is posted, so a failure halfway leaves only
    the rest. GitLab has no *Request changes* here.
  - A draft whose line the diff no longer shows goes in the review's text, with its file and line.
  - Why not a pending review on GitHub: REST can't add a comment to a pending review (only GraphQL can), and GitHub
    allows one pending review per person per PR, so a review you started on github.com would get in the way.
- *Reply* on a thread posts at once (GitHub: GraphQL `addPullRequestReviewThreadReply`; GitLab: a note on the
  discussion).
- *Resolve conversation* and *Unresolve* change the thread at once (GitHub: GraphQL `resolveReviewThread`,
  `unresolveReviewThread`, offered where GitHub says you may; GitLab: `PUT …/discussions/{id}` with `resolved`, on a
  resolvable discussion).
- A comment from the Conversation's box posts at once on the pull request as a whole, not in your review (GitHub:
  `POST /repos/{o}/{r}/issues/{n}/comments`; GitLab: a note on the merge request). A network failure says it may have
  been posted, so it isn't sent twice blindly.
- The Conversation is read with the pull request, in the same call: GitHub's GraphQL `timelineItems` (the last 100:
  comments, reviews, commits, merged, closed, reopened, ready or draft, force-pushed, review asked; past 100 the pane
  says so), or its `comments` alone on an Enterprise server that doesn't know them (asked again with the older query,
  then the plain one); GitLab's discussions, already read for the threads (the notes not on a line:
  people's as comments, GitLab's own as events on their first line). A review of comments on lines only, and your
  pending review, are left out: the threads show them.
- A finding's text and its suggested change come from an agent that read the PR author's code, so they are
  untrusted: a suggestion is shown, and posted only as plain text in a comment you chose to post, never applied.
- *Dismiss* is local: it hides the finding and keeps your reason. A later slice can send dismissals back to the
  reviewer's instructions ("Dismiss: hide it and teach the agent" on the canvas).

## Changes to Sprocket

Three staged pull requests on Sprocket, in this order. Tracket keeps working unchanged after each one.

**S1: a pull request as the subject of a run.** Merged in Sprocket (#7).
- `POST /v1/runs` takes `pullRequest: {repo, number, title, url, headSha, baseRef}` instead of `ticket` (exactly one
  of the two, or neither as today).
- `GET /v1/runs?pr=owner%2Frepo%23412` lists a PR's runs, latest first. `GET /v1/tickets` keeps listing ticket runs only,
  so PR runs don't show up in Tracket.
- A workflow says it is offered for PRs with `offerForPullRequests: true`, and `GET /v1/workflows?for=pr` lists them.
  Its steps can read `{{ pr.number }}`, `{{ pr.baseRef }}` and the rest.
- Sprocket's Runs view shows the PR where it shows the ticket today.
- **The PR's code is untrusted.** The checkout is someone else's branch, with its own `.claude/` settings, hooks and
  `CLAUDE.md`. Today the agent host loads `user` and `project` settings for every job. A job on a PR loads `user`
  settings only, so a PR can't add hooks or allow rules to the session that reviews it.
- An agent type can list read-only shell commands it may run without asking (`allowBash: ["git diff *", "git log *",
  "git show *", "git blame *"]`), checked in the agent host's `PreToolUse` hook. Commands joined with `;`, `&&`, `|`
  or redirections don't match and are asked about.

**S2: findings.** Merged in Sprocket (#8).
- The agent host serves a `report_finding` tool on its own MCP server, next to `post_note`:
  `{severity: high|medium|low, title, file?, line?, endLine?, body, suggestion?}`. A step turns it on with
  `findings: true`, and the tool is read-only as far as approval policies go.
- The agent host only creates its own MCP server when `needsServer` says so (a board, colleagues or a team), and an
  agent with `mcp: []` and no server gets `disallowedTools: ['mcp__*']`, which would block `report_finding` too. So
  `needsServer` also counts `findings: true`, and those jobs get `strictMcpConfig` like board jobs do.
- S2 also adds the *Review a pull request* workflow file and the `summarizer` agent type.
- The core keeps findings in a `findings` table, per job, with the head commit they were made at.
  `GET /v1/runs/{id}/findings` returns them, superseded jobs left out.
- The engine merges findings from parallel reviewers that point to the same place with the same title, and keeps who
  found each.
- Why a tool rather than a JSON output field: output fields are text, number, yes/no or a list of text, with no list
  of objects. A tool also lets the agent report as it goes, so findings appear before the job ends.

**S3: questions.** Merged in Sprocket.
- `POST /v1/questions {agentType, folder, context, question, pullRequest?, ticket?}` → `{id}`. It starts one agent
  session in the folder, outside any run.
- `GET /v1/questions/{id}` → `{state, turns: [{question, answer}], costUsd, error}`, the last `answer` growing while
  the agent writes.
- `POST /v1/questions/{id}/follow-ups {question}` resumes the same SDK session.
- `POST /v1/questions/{id}/cancel`.
- Whatever the agent type says, a question runs with read-only tools (`Read`, `Grep`, `Glob`, and no `Bash`), no MCP servers, no board, and policy *Never*, as nothing it can do needs asking. It shows in Sprocket's
  activity log with its cost.
- Optional `fromJob`: for a finding, the question can resume the reviewer's own session (forked, so the job stays as it
  was) instead of starting fresh. The agent then knows why it flagged the line, which is closer to a "/btw" than a
  fresh session that has to work it out again. It costs more context. Whether to make it the default for findings is
  an open decision.
- Tracket can use it later for "ask about this ticket".

**Fix: a workflow, no new call.** On Sprocket's branch `fix-a-pull-request` (2026-12-02).
- The *Fix on a pull request* example workflow, with both `offerForPullRequests` and `forRequests`. A Sprocket set up
  before it gets it by copying the file into its workflows folder, or by ticking both boxes on a workflow of its own.
- `GET /v1/workflows?offered=true` (Tracket's list) leaves such a workflow out: Tracket takes the first workflow that
  runs requests for its "Ask an agent".

## What LeafDiff calls

| Where | Call | For |
| --- | --- | --- |
| GitHub | `GET /search/issues`, `GET /repos/{o}/{r}/pulls/{n}`, `/files`, `/reviews`, checks | The list and the pane |
| GitHub | GraphQL `pullRequest.reviewThreads`, `statusCheckRollup` if needed | Threads, resolved or not; checks |
| GitHub | GraphQL `markFileAsViewed`, `unmarkFileAsViewed` | The *Viewed* mark |
| GitHub | `POST /repos/{o}/{r}/pulls/{n}/reviews` with `event` and `comments` | Your review, in one call |
| GitHub | GraphQL `addPullRequestReviewThreadReply` | Reply on a thread |
| GitHub | GraphQL `pullRequest.timelineItems` (or `comments`) | The Conversation |
| GitHub | GraphQL `resolveReviewThread`, `unresolveReviewThread` | Resolve or unresolve a thread |
| GitHub | `POST /repos/{o}/{r}/issues/{n}/comments` | A comment on the pull request, at once |
| GitLab | `GET …/merge_requests/{n}/discussions` | Threads and the Conversation |
| GitLab | `POST …/discussions/{id}/notes`, `PUT …/discussions/{id}` | Reply on a thread; resolve or unresolve it |
| GitLab | `POST …/merge_requests/{n}/notes` | A comment on the merge request, at once (and a review's text) |
| Sprocket | `GET /v1/health`, `GET /v1/workflows?for=pr` | Sign-in, the workflow menu |
| Sprocket | `POST /v1/runs`, `GET /v1/runs?pr=`, `GET /v1/runs/{id}/findings` | Review |
| Sprocket | `POST /v1/runs/{id}/cancel`, `POST /v1/jobs/{id}/retry`, `POST /v1/runs/{id}/show` | Run actions, "Open in Sprocket" |
| Sprocket | `POST /v1/questions`, `GET /v1/questions/{id}`, follow-ups, cancel | Explain |
| Sprocket | `POST /v1/runs` with `request`, `GET /v1/runs?pr=` | Fix: start, and whether a run is going before a start, a push or a discard |
| git | `commit`, `push origin HEAD:refs/heads/<headRef>` (no hooks, only while the branch hasn't moved) | Fix: pushing the change you read |

## Your data

- **To GitHub:** what you post: comments, replies, resolved threads, review decisions, and the commit of a fix you push (with git, as
  you). Nothing else is written.
- **To Sprocket:** the PR's repository, number, title, link, head commit and base branch, the checkout folder, and the
  text of the item you ask about with its diff hunk. Sprocket's agents read the checkout on disk and send what they
  need to Anthropic, as for any Claude Code session.
- **Kept locally:** item state, questions and answers, the repository mapping, in the app's SQLite file. Tokens stay in
  Credential Manager. On its first start LeafDiff copies both from Difflet, its name up to v0.2.0 (`carry_over.rs`):
  the database from `com.difflet.app`'s data folder, then the tokens of its connectors and of Sprocket. Difflet's own
  are left as they are.
- **To github.com, for updates:** an installed app asks for the latest release when it starts (unless turned off in
  Settings › Updates): GitHub sees your IP address and nothing else. A development build never asks.

## Later

- Fix on PRs from forks (a push to the fork, where its owner lets maintainers), *Fix all High findings* in one run,
  and a review started by itself after a push (the canvas's *Re-review*).
- File actions: *Write tests for it*, *Ask the code owner*.
- *Find it elsewhere* across repositories, *Create Jira ticket* through Tracket.
- Dismissals that teach the reviewer, Windows notifications, a push stream from Sprocket instead of polling.

## Open decisions

- **The name.**
- **Where review workflows live.** In Sprocket's `workflows/` folder like the others, or in the repository under review
  (`.sprocket/workflows/`), so each repository has its own checks (Helm, Terraform…).
- **Large PRs.** The canvas's example has 16 files that change the same line. The summariser should group findings
  like "same in 14 tenant files", but whether the engine or the agent does the grouping is open.
- **Explain from the reviewer's session** (`fromJob` in S3) by default for findings, or a fresh session every time.
- **Cost.** A review of a large PR can cost more than it is worth. A limit per review, in dollars, set on the workflow,
  may be needed.
