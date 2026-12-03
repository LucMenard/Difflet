# difflet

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
