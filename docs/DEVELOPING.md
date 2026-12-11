# Developing LeafDiff

```powershell
npm install
npm run tauri dev
```

`tauri dev` builds "LeafDiff Dev", with its own identifier and icon, on port 1440 (Tracket uses 1420 and Sprocket
1430). `npm run dev` alone serves the interface in a browser with made-up data (`src/lib/fixtures.ts`), to look at the
screens without GitHub or Sprocket.

Checks: `npm test` (diff and context helpers), `npx tsc -b`, `npm run lint`, and in `src-tauri`: `cargo test`,
`cargo clippy --all-targets`.

A release build, as the pipeline makes it (the installer, and its signature for the updater):

```powershell
npm run release:build       # needs TAURI_SIGNING_PRIVATE_KEY set, for the update signature
```

## Release notes: changesets

The notes on the release page are written as the work happens, with [Changesets](https://github.com/changesets/changesets).
Every change to the app adds a changeset, a small file in `.changeset/` that says what changed in a sentence its users
would understand:

```powershell
npm run changeset            # pick minor for a feature, patch for a fix, then describe it
npm run changeset -- --empty # for a change nobody will notice (docs, CI, refactor)
```

Commit the file with the change. A check on pull requests into `main` fails without one when the app's code changed;
commits pushed straight to `main` aren't checked.

## Releasing

Work lands on `main`; `release` is production. Pushing to `release` is what releases. It works as in
[Sprocket](https://github.com/lmenard-chaps/Sprocket/blob/main/docs/DEVELOPING.md).

**Once, before the first release:**

1. Make the key that signs updates, and keep it outside the repository:

   ```powershell
   npx tauri signer generate -w $HOME\.tauri\difflet.key
   ```

2. Put the public key (the content of `difflet.key.pub`) in `src-tauri/tauri.conf.json` under
   `plugins.updater.pubkey`, in place of `REPLACE_WITH_THE_UPDATER_PUBLIC_KEY`, and get that onto `main`.
3. Put the private key and its password in the repository secrets `TAURI_SIGNING_PRIVATE_KEY` and
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (Settings → Secrets and variables → Actions).
4. Let Actions open pull requests: Settings → Actions → General → *Allow GitHub Actions to create and approve pull
   requests*.

**Keep a backup of that key**: apps already installed accept updates signed by it only, so losing it means everyone
has to reinstall by hand.

**Each release:**

1. Fast-forward `release` to `main`:

   ```powershell
   git push origin origin/main:refs/heads/release
   ```

2. The **Release** workflow does the rest. It first checks that the signing key and the public key are there, and
   stops before changing anything when they aren't. Then it gathers the changesets into `CHANGELOG.md` and raises the
   version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, commits that to `release` and
   opens a pull request from `release` into `main`. **Merge that pull request with a merge commit**, not a squash,
   before the next release: it keeps the changesets from being gathered twice, and lets the next push to `release`
   fast-forward. Then it lints and tests, builds the installer, signs the update, publishes `v<version>` with the
   changelog as its notes, and checks that the release has the installer, its signature and a valid `latest.json`.
3. Installed apps pick the update up from that `latest.json`.

The version in the repository is `0.0.0` until the first release: the changeset that describes it raises it to
`0.1.0`. A push to `release` with no changeset to gather releases nothing, since its version is already tagged. If
the build fails after the version commit, run the **Release** workflow again from the **Actions** tab, on the
`release` branch.
