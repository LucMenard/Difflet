# 0002: Connectors for GitHub, GitHub Enterprise and GitLab

Date: 2026-12-01. Status: accepted.

## Context

LeafDiff first read pull requests from github.com only, with one token. The first real user's pull requests live on a
GitHub Enterprise host, and they want to follow repositories on several hosts at once: GitHub, GitHub Enterprise,
GitLab and a self-hosted GitLab.

## Decision

- A **connector** is one account on one host: a kind (GitHub or GitLab), a name, the host's web address, and the
  login its token belongs to. Several can be set up at once, in Settings › Accounts. Each token is kept in Credential
  Manager under its own entry (`com.leafdiff.app` / `connector:<id>`).
- The API address comes from the web address: `api.github.com` for github.com, `api.<name>.ghe.com` for GitHub
  Enterprise Cloud with data residency, `<host>/api/v3` (REST) and `<host>/api/graphql` for a GitHub Enterprise
  server, `<web>/api/v4` for GitLab (a path prefix such as `/gitlab` is kept). https only.
- A token is sent only to its connector's API address, built from fixed paths; requests don't follow redirects, and
  nothing taken from an answer is used as an address.
- Each provider turns its answers into the same shapes, so the interface shows a GitLab merge request like a pull
  request: its `iid` is the number, its project's full path the repository, its diff notes the threads, its head
  pipeline the checks.
- The list asks every connector at once and merges the answers. A connector that fails is named above the list; the
  others still show.
- Clones are linked per connector. A checkout fetches `refs/pull/<n>/head` on GitHub and
  `refs/merge-requests/<n>/head` on GitLab.
- Sprocket takes a pull request's `host` and `kind` when it isn't on github.com (S4). github.com pull requests are sent
  and keyed as before, so an older Sprocket keeps working for them.

## Consequences

- Existing links between repositories and clones were github.com's only, and are dropped by the migration: they have
  to be made again, with their connector. The previous single GitHub token is no longer read.
- GitHub Enterprise servers older than 3.17 lack generally available fine-grained tokens, and some organizations
  allow only classic ones: Settings asks for a classic token with the `repo` scope for Enterprise.
- GitLab has no "reviewed by me" search: *Done* lists merged merge requests you are a reviewer on.
- GitLab doesn't count added and removed lines on a merge request; they are counted from the diffs.
