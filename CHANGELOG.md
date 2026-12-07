# leafdiff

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
