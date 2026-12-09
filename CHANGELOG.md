# leafdiff

## 0.5.0

### Minor Changes

- [#24](https://github.com/LucMenard/Difflet/pull/24) [`29019da`](https://github.com/LucMenard/Difflet/commit/29019dadaf0f4be40290ebf2ade43b68efcd320d) Thanks [@LucMenard](https://github.com/LucMenard)! - **Ask for a change** beside Review with Sprocket: describe a change in your own words, choose the context to give (the diff, the findings, the conversation, only the file you are viewing) and where the agent works. **On this computer**, the change waits in the checkout: read it, push it as a commit, open the checkout, ask for another change on top of it, or discard it. **On the pull request branch**, LeafDiff pushes it as one commit once the agent is done, on top of any new commits of the branch; if they conflict, nothing is pushed and the change waits here. Your own pull requests default to the branch, others' to this computer, and pushing to someone else's branch needs a tick and never goes on their new commits. A fix you push by hand now goes on new commits of the branch too, instead of being refused.

- [#19](https://github.com/LucMenard/Difflet/pull/19) [`2f15454`](https://github.com/LucMenard/Difflet/commit/2f1545408294260f11ab878e7a7fa0ed89ad78fe) Thanks [@LucMenard](https://github.com/LucMenard)! - Code in the diff is now coloured like in an editor (keywords, property names, strings, numbers, comments, punctuation), with the language picked from the file extension: YAML, HCL (.tofu, .tf, .hcl), JSON, C#, Python, Bash, PowerShell and Markdown, and Helm's Go templates (.tpl) as YAML with their `{{ … }}` actions picked out. Added and removed lines keep their green or red background. A Markdown file has a **Source / Rendered** switch on its header: Rendered shows it formatted, with added text tinted and removed text struck through. **Settings › Code colours** turns colouring off, chooses Standard or Soft colours, renders Markdown by default, and maps your own extensions to a language.

- [#22](https://github.com/LucMenard/Difflet/pull/22) [`bbc42b0`](https://github.com/LucMenard/Difflet/commit/bbc42b066e73bb5195b28323b7e0d3201182b680) Thanks [@LucMenard](https://github.com/LucMenard)! - Each pull request you review now has a status of yours, worked out by LeafDiff and kept on this computer. The host is never told. There are six: **Waiting for my review**, **Review running** (an agent LeafDiff started is at work), **Needs my decision** (an agent asks you something, or its review found what you haven't dismissed), **Review to publish** (comments drafted), **Review done** (published at the pull request's current commit; new commits bring it back to waiting) and **Blocked** (CI failing, or the review failed). On To review and All, the board has one column per status, each row shows its status, the filter has a **Your status** section, and the line under the title counts what needs you. Mine and Done keep the host's columns. Click the status beside the pull request's title to set it by hand, or pick **Automatic** to go back. Publishing a review sets it back to automatic.

- [#25](https://github.com/LucMenard/Difflet/pull/25) [`b71891e`](https://github.com/LucMenard/Difflet/commit/b71891e5c531e9e0c0e91b3b093c4c6125b790a4) Thanks [@LucMenard](https://github.com/LucMenard)! - More can be dragged: a file (from the file list or its name over the diff), a pull request (from the list or the board) and a comment of the conversation. The drop screen now covers only the pull request, or the board, and shows up to four actions around a round Cancel. Drop a file to ask for a change to it alone, explain it, comment on the whole file or mark it viewed; a pull request to review it with Sprocket, request a review from a group or a favourite (hold it over Request a review), ask for a change, and publish your review or set its status; a comment to quote it or turn it into a change. Comments on a whole file are new, and every drop action is also a button or a command.

- [#20](https://github.com/LucMenard/Difflet/pull/20) [`b92e745`](https://github.com/LucMenard/Difflet/commit/b92e7450c9015353165166b4f396fb42d8b43617) Thanks [@LucMenard](https://github.com/LucMenard)! - Publishing a review is clearer. A finding's **Post** button is now **Add to review**, as it only adds a comment to your review. While you have comments or a summary not published, the review bar says so with a **Publish…** button. The dialog, **Publish your review**, says what it publishes and shows it being published; once done, the pull request shows **Review published on GitHub** with a link to it. If publishing fails, nothing is lost: the dialog stays open with your verdict, summary and comments, and offers **Retry publishing**. When GitHub doesn't answer, LeafDiff first checks whether the review got there anyway, so retrying never publishes it twice.

- [#26](https://github.com/LucMenard/Difflet/pull/26) [`d48e0ac`](https://github.com/LucMenard/Difflet/commit/d48e0ac6033bec021bd75a930eb339113ec20fbd) Thanks [@LucMenard](https://github.com/LucMenard)! - Review diff: once a change you asked for is pushed, its card shows the commit's files and diff on request.

- [#23](https://github.com/LucMenard/Difflet/pull/23) [`9809094`](https://github.com/LucMenard/Difflet/commit/98090945dc07305feb3d7a2aff50ff3e5ed67261) Thanks [@LucMenard](https://github.com/LucMenard)! - Request a review from under the title: pick groups, favourite people or anyone on the repository, and the request is sent on GitHub or GitLab at once. The reviewers show there with where each stands. Groups and favourites are set in Settings, Reviewers, for each account.

- [#18](https://github.com/LucMenard/Difflet/pull/18) [`cd9afba`](https://github.com/LucMenard/Difflet/commit/cd9afbaa5b01713a5a0928fe7ca4fd16ee32a0be) Thanks [@LucMenard](https://github.com/LucMenard)! - Settings › Appearance has a **Text size** (Small, Default, Large, Larger) that scales the whole interface at once, and a **Code size** (12 to 16 px) for diff lines and file paths on their own. **Ctrl +** and **Ctrl −** change the text size from anywhere, and **Ctrl 0** puts it back to Default. Both are kept on this computer.

- [#21](https://github.com/LucMenard/Difflet/pull/21) [`f060914`](https://github.com/LucMenard/Difflet/commit/f060914d5c1497a38007dea3ed9bd52a6a8e4b9d) Thanks [@LucMenard](https://github.com/LucMenard)! - Update a pull request from its target branch. When it lacks commits of its target, the Overview says so (**3 commits behind main**) with an **Update with merge** button. Its menu offers the other way, **Update with rebase**, and the way you pick is remembered for the repository. On someone else's pull request only a merge is offered, and LeafDiff says it adds a merge commit to their branch. A rebase would rewrite it. GitLab updates a merge request by rebase only, so there it is offered on your own merge requests. The host does the update, and only while the branch is still at the commit you see. If the branch conflicts with its target, LeafDiff says so and links to the host to resolve it.

## 0.4.0

### Minor Changes

- [#15](https://github.com/LucMenard/Difflet/pull/15) [`31032de`](https://github.com/LucMenard/Difflet/commit/31032de2d98844e13f323ae0ca741eb3aa40c3de) Thanks [@LucMenard](https://github.com/LucMenard)! - Agents on your pull requests can now ask you for permission in LeafDiff. A **Requests** button in the title bar shows how many are waiting; its panel says which agent asks, on which pull request and what it wants to run, and you can **Allow once** or **Deny** without opening Sprocket. A decision is held for a few seconds so you can **Undo** it. LeafDiff never asks Sprocket to remember an answer on a pull request. The same ask also shows at the top of that pull request's Overview, where its agent is paused until you answer.

- [#15](https://github.com/LucMenard/Difflet/pull/15) [`31032de`](https://github.com/LucMenard/Difflet/commit/31032de2d98844e13f323ae0ca741eb3aa40c3de) Thanks [@LucMenard](https://github.com/LucMenard)! - Difflet is now called LeafDiff. It installs as a new app, next to Difflet: the first time it starts, it takes over Difflet's connectors, their tokens and what Difflet kept about your pull requests. You can then uninstall Difflet. The theme, the layout and the list's settings start from their defaults.

- [#15](https://github.com/LucMenard/Difflet/pull/15) [`31032de`](https://github.com/LucMenard/Difflet/commit/31032de2d98844e13f323ae0ca741eb3aa40c3de) Thanks [@LucMenard](https://github.com/LucMenard)! - A new look, and the pull request's conversation:
  
  - A floating title bar, rounded panels and new colours, light and dark. With no pull request open, your reviews show as a board by where they stand (open, changes requested, approved, blocked), or as a wide list (Settings › Appearance).
  - **Conversation** in the Overview: comments on the pull request, reviews, commits and other events, Sprocket's reviews and the review threads, in order. Show all, or the unresolved threads only.
  - Comment on the pull request right away, outside your pending review; quote what someone wrote; resolve or unresolve a thread, on GitHub and GitLab.
  - Sprocket's own logo where Sprocket is at work.

### Patch Changes

- [#15](https://github.com/LucMenard/Difflet/pull/15) [`31032de`](https://github.com/LucMenard/Difflet/commit/31032de2d98844e13f323ae0ca741eb3aa40c3de) Thanks [@LucMenard](https://github.com/LucMenard)! - LeafDiff's icon, in the taskbar and the installer, is now the leaf. While something loads, the leaf comes together: its halves slide in from opposite corners and meet, then the minus and the plus pop in. With reduced motion it stays still.

## 0.3.0

### Minor Changes

- [#9](https://github.com/LucMenard/Difflet/pull/9) [`1e519b4`](https://github.com/LucMenard/Difflet/commit/1e519b41a5a24681dbdfbc66db6aaefe99500262) Thanks [@LucMenard](https://github.com/LucMenard)! - A new look, and the pull request's conversation:
  
  - A floating title bar, rounded panels and new colours, light and dark. With no pull request open, your reviews show as a board by where they stand (open, changes requested, approved, blocked), or as a wide list (Settings › Appearance).
  - **Conversation** in the Overview: comments on the pull request, reviews, commits and other events, Sprocket's reviews and the review threads, in order. Show all, or the unresolved threads only.
  - Comment on the pull request right away, outside your pending review; quote what someone wrote; resolve or unresolve a thread, on GitHub and GitLab.
  - Sprocket's own logo where Sprocket is at work.

### Patch Changes

- [#9](https://github.com/LucMenard/Difflet/pull/9) [`1e519b4`](https://github.com/LucMenard/Difflet/commit/1e519b41a5a24681dbdfbc66db6aaefe99500262) Thanks [@LucMenard](https://github.com/LucMenard)! - Difflet's icon, in the taskbar and the installer, is now the leaf. While something loads, the leaf comes together: its halves slide in from opposite corners and meet, then the minus and the plus pop in. With reduced motion it stays still.

## 0.2.0

### Minor Changes

- [#6](https://github.com/LucMenard/Difflet/pull/6) [`2c099f1`](https://github.com/LucMenard/Difflet/commit/2c099f1b97d0dff90828640309aeed77f344bc77) Thanks [@LucMenard](https://github.com/LucMenard)! - A new look, and the pull request's conversation:
  
  - A floating title bar, rounded panels and new colours, light and dark. With no pull request open, your reviews show as a board by where they stand (open, changes requested, approved, blocked), or as a wide list (Settings › Appearance).
  - **Conversation** in the Overview: comments on the pull request, reviews, commits and other events, Sprocket's reviews and the review threads, in order. Show all, or the unresolved threads only.
  - Comment on the pull request right away, outside your pending review; quote what someone wrote; resolve or unresolve a thread, on GitHub and GitLab.
  - Sprocket's own logo where Sprocket is at work.

## 0.1.0

### Minor Changes

- [#2](https://github.com/LucMenard/Difflet/pull/2) [`722a8c8`](https://github.com/LucMenard/Difflet/commit/722a8c8eefa40d491b69c78c303e30173faba28f) Thanks [@LucMenard](https://github.com/LucMenard)! - The first release of Difflet, a desktop client for reviewing pull requests with Sprocket's agents:
  
  - Pull requests from GitHub, GitHub Enterprise, GitLab and self-hosted GitLab, grouped by repository. Icons say where each one stands (conflicts, changes requested, pending, approved, mergeable, draft) and its CI, and each repository has an overview of its pull requests. With labels, filters and order.
  - The pull request with its description, checks, reviewers, threads and its diff, file by file or all at once.
  - **Review with Sprocket**: agents review the pull request and report findings on the lines they are about.
  - **Explain** a finding, a thread, a line, a file or the whole pull request.
  - **Your review**: draft comments on the diff or from a finding, then Comment, Request changes or Approve. Reply on threads.
  - **Fix**: an agent changes the code for a finding or a thread in a local checkout; you read the diff, and Difflet pushes it when you say so.
  - Drag and drop, a command palette (Ctrl K), and updates from inside the app.
