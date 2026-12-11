# LeafDiff

[![Latest release](https://img.shields.io/github/v/release/lmenard-chaps/LeafDiff)](https://github.com/lmenard-chaps/LeafDiff/releases/latest)
[![CI](https://github.com/lmenard-chaps/LeafDiff/actions/workflows/ci.yml/badge.svg)](https://github.com/lmenard-chaps/LeafDiff/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**LeafDiff is a desktop client for reviewing pull requests with Claude agents.**

Every pull request that waits on you, from GitHub, GitHub Enterprise and GitLab, in one list. Read the diff, comment on
lines, and let [Sprocket](https://github.com/lmenard-chaps/Sprocket)'s agents review, explain and fix. Nothing is posted or
pushed until you click.

Website: <https://lmenard-chaps.github.io/LeafDiff/> · Windows only for now.

![LeafDiff's pull request view: description, agent review and findings](site/img/pull-request-light.png)

<table>
  <tr>
    <td><img src="site/img/reviews-light.png" alt="Pull requests on a board by review stage"><br><sub>Your pull requests, by where they stand</sub></td>
    <td><img src="site/img/files-light.png" alt="A diff with a finding and review threads under the lines"><br><sub>The diff, with findings and threads under their lines</sub></td>
  </tr>
</table>

<sub>Screenshots with made-up pull requests.</sub>

LeafDiff was called Difflet up to v0.2.0. It installs next to Difflet and, on first start, takes over its connectors, their
tokens and the rest of what Difflet kept. Difflet's own copies stay where they are.

## Install

1. Download the installer from the [latest release](https://github.com/lmenard-chaps/LeafDiff/releases/latest) and run it.
2. In Settings › Accounts, add a connector for each account and host, with a token.
3. In Settings › Repositories, link each repository to its clone on your computer.

For agent reviews, also install [Sprocket](https://github.com/lmenard-chaps/Sprocket). Without it LeafDiff is a pull request
client and nothing more. Installed apps update themselves: a band under the title bar offers each new version.

Tokens and details for each host: [docs/REFERENCE.md](docs/REFERENCE.md#setting-it-up).

## What you get

- **One list for every host.** GitHub, GitHub Enterprise, GitLab and self-hosted GitLab, in four tabs: To review, Mine, All
  and Done. Each row shows where its pull request stands (conflict, changes requested, pending, approved, mergeable,
  draft) and its CI. Group by repository, filter, sort, switch between a board and a list.
- **A real review.** Read the diff file by file or all at once, mark files as viewed, click a line (or Shift+click a
  range) to comment, start a suggested change, reply to threads in place. Comments stay drafts until you choose which to
  send with Comment, Request changes or Approve.
- **Agent reviews.** *Review with Sprocket* checks out the pull request and runs a review workflow. Its findings show in
  the Overview and under the lines they point to. Publish one to your review, talk about it, or dismiss it.
- **Explain.** Ask an agent about a finding, a thread, a file, the whole pull request or the lines you selected. It
  only reads, and its answer is for you until you turn it into a comment.
- **Fix.** On a finding or a thread, ask an agent to change the code in the checkout. You approve each change in
  Sprocket, read the result as a diff, and only then push it as one commit, if the branch hasn't moved.
- **Drag and drop, and a command palette.** Drop a pull request, a finding or a file on what to do with it. `Ctrl K` finds a
  pull request or runs an action.

## Safety

- Tokens are kept in Windows Credential Manager.
- Agents never post anything for you: reviews, comments and pushes all wait for your click.
- A fix is pushed only as a single commit by you, and only if the pull request's branch hasn't moved since.
- Agents asking to run a tool on a pull request wait for your answer, and an answer is never remembered.
- Pull requests are other people's code: Sprocket loads none of the checkout's own settings or hooks for them.

## Documentation

- [Reference](docs/REFERENCE.md): every feature, and how to set up connectors, Sprocket and repositories
- [Architecture](docs/ARCHITECTURE.md) and its [decisions](docs/adr)
- [Developing and releasing](docs/DEVELOPING.md): build, test, changesets, signing
- [Changelog](CHANGELOG.md)

## Build from source

Needs Node 22, Rust with the MSVC toolchain, and the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

```powershell
npm install
npm run tauri dev
```

`npm run dev` alone serves the interface in a browser with made-up data, which is how the screenshots here were made.

## License

MIT, see [LICENSE](LICENSE).
