# 0001: PR Reviewer is a desktop pull request client that uses Sprocket's agents

Date: 2026-11-30. Status: proposed. "PR Reviewer" is a working name.

## Context

Sprocket runs Claude agent workflows on Jira tickets, and Tracket is the Jira client that starts them. Reviewing pull
requests has no such tool yet. The canvas "Task & Agent Tracker" (page V2, the two *PR Reviewer* artboards) shows a
review pane where agents review a PR, findings land on the lines they point to, and dragging a PR, a finding or a file
onto targets hands it to an agent or acts on it.

What we want from it:

- agents review a PR and report findings we can act on one by one;
- a quick way to ask why something is a problem, with the code at hand, without starting a workflow;
- later, an agent that fixes a finding or a reviewer's comment on the PR's branch.

## Decision

- PR Reviewer is a separate Tauri 2 desktop app, with the same stack as Tracket and Sprocket, and Windows only.
- It owns everything GitHub: reading PRs, threads and checks, and every write (comments, replies, review decisions),
  made only when you click. It authenticates with a fine-grained personal access token kept in Credential Manager
  and read only by the Rust side.
- It runs no agents. Reviews and questions go to Sprocket over its loopback HTTP API, with the token Sprocket keeps in
  the keychain, as Tracket does.
- It makes the local checkout agents read: a git worktree at the PR's head, in a clone you map to each repository.
- The first slice is the PR list, the review pane, Review and Explain. Fix comes later.
- Sprocket gets three staged changes: a PR as the subject of a run, with user settings only and read-only git
  commands allowed (S1), findings reported through a tool, with the review workflow (S2), and quick questions outside
  runs (S3). Each one leaves Tracket working as it is.

## Consequences

- A third app, and Sprocket's API grows beyond tickets. S1 makes the run's subject a choice between a ticket and a PR
  instead of always a ticket.
- Agents in the first slice don't write to GitHub on their own. Review agent types get no MCP servers, and any shell
  command other than a short list of read-only git commands waits for your approval in Sprocket. Agent sessions on a
  PR load only your user settings, never the settings of the branch under review.
- Reviews depend on a local clone of each repository. A repository you haven't mapped can be read in the app but not
  reviewed by agents.
- Fix is harder than Review. It needs a branch that tracks the PR's head, a push, and a way to handle forks. Leaving it
  out of the first slice keeps every agent action read-only.
- Like Sprocket, nothing progresses while Sprocket is closed. PR Reviewer says so instead of failing silently.
