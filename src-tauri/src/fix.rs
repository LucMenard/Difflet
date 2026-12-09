//! Fix: an agent of Sprocket changes the files of a pull request's checkout to fix what you point at (a finding, a
//! reviewer's comment). Nothing leaves this computer by itself: you read the change here, and LeafDiff commits and
//! pushes it to the pull request's branch when you click.
//!
//! - One fix at a time per pull request, kept in `fixes` with the commit it started from.
//! - The agent's run is Sprocket's. On a pull request it asks before every change, as the code is someone else's.
//!   That Sprocket keeps the agent's writes to what you approve is relied on here: what it writes outside the
//!   checkout (git's own configuration, say) is neither shown nor undone by LeafDiff.
//! - What is pushed is one commit of yours on the commit the fix started from, whatever the agent committed itself:
//!   only the change you were shown (its mark is checked again when pushing), and no history of the agent's.
//! - A change that can't be shown whole (content that isn't text, a repository inside the repository, a diff too long)
//!   isn't pushed.
//! - The push goes to the branch only while it is at the commit the host last said, never to a fork, never anywhere
//!   else. When the branch got new commits since the fix started, the commit is put on them first; if it conflicts
//!   with them, nothing is pushed and the change stays as it was.
//! - Ask for a change, on the pull request's branch: LeafDiff pushes the change itself once the agent is done (see
//!   `push_ended`). On a pull request that isn't yours it does so only while the branch has no new commits.
//! - No hook of the repository runs for any of it: every git command here goes through `checkout::git`.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::checkout::{GIT_LOCK, blocking, check_branch, check_clone, check_sha, checkout_path, git, is_worktree_of, repo_of_remote};
use crate::db::{Db, Fix, pr_key};
use crate::error::{AppError, Result};
use crate::forge::{Cache, Connector, PrDetail, connector_for, read_detail};
use crate::sprocket::{self, PullRequest, SprocketHttp};

/// What the agent is asked: the finding or the thread, and what you added
const MAX_REQUEST: usize = 8000;
const MAX_TITLE: usize = 200;
const MAX_MESSAGE: usize = 2000;
/// A longer diff is shown cut, and isn't pushed from here
const MAX_PATCH: usize = 300_000;

fn git_error(message: String) -> AppError {
    AppError::new("git", message)
}

/// The pull requests on which a review or a fix is being started, pushed or discarded: one such step at a time on
/// each, so that two can't both find the way clear and both go.
#[derive(Default)]
pub struct Working(Mutex<HashSet<String>>);

pub struct WorkingGuard<'a> {
    working: &'a Working,
    key: String,
}

impl Working {
    pub fn claim(&self, key: &str) -> Result<WorkingGuard<'_>> {
        let mut set = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if !set.insert(key.to_string()) {
            return Err(AppError::new("busy", "Something is already being started or pushed on this pull request: try again in a moment"));
        }
        Ok(WorkingGuard { working: self, key: key.to_string() })
    }
}

impl Drop for WorkingGuard<'_> {
    fn drop(&mut self) {
        self.working.0.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.key);
    }
}

/// One file of the change
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    pub path: String,
    /// `added`, `modified` or `deleted`
    pub status: String,
    pub additions: Option<u64>,
    pub deletions: Option<u64>,
}

/// What the fix changed in the checkout, against the commit it started from.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub files: Vec<ChangedFile>,
    /// A unified diff, cut when very long
    pub patch: String,
    pub cut: bool,
    /// The agent made commits of its own, against its instructions: what is pushed is still one commit of yours
    pub committed: bool,
    /// Stands for the whole change: pushing takes only the one you were shown
    pub mark: String,
    /// Why it can't be pushed from here: it can't be shown whole
    pub blocked: Option<String>,
    /// The checkout it is in
    pub folder: String,
}

/// FNV-1a: the same text gives the same mark on every start of the app
fn mark_of(text: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn diff(path: &Path, more: &[&str]) -> Result<String> {
    // No program of the repository's choosing runs to show a diff, and nothing in it is hidden as "binary" because
    // the repository's `.gitattributes` says so (`--text`). Whole blob names, so the mark stands for the content
    let mut args = vec!["-c", "core.quotePath=false", "diff", "--no-ext-diff", "--no-textconv", "--text", "--full-index", "--no-color", "--no-renames"];
    args.extend_from_slice(more);
    git(path, &args).map_err(git_error)
}

/// The checkout as it stands (new files included) against `base`.
pub(crate) fn change_of(path: &Path, base: &str) -> Result<Change> {
    // New files count too: git is told of them without their content, so the diff shows them
    git(path, &["add", "--intent-to-add", "--", "."]).map_err(git_error)?;
    let head = git(path, &["rev-parse", "HEAD"]).map_err(git_error)?;
    Ok(Change { committed: !head.eq_ignore_ascii_case(base), ..change_in(path, &[base])? })
}

/// One commit of the checkout against its parent: a change as it was pushed.
fn commit_change(path: &Path, sha: &str) -> Result<Change> {
    let parent = format!("{sha}^");
    change_in(path, &[&parent, sha])
}

/// What changed between the commits in `range` (one: against the checkout as it stands)
fn change_in(path: &Path, range: &[&str]) -> Result<Change> {
    let with = |what: &[&str]| {
        let mut args = what.to_vec();
        args.extend_from_slice(range);
        args.push("--");
        diff(path, &args)
    };
    let counts = with(&["--numstat"])?;
    let names = with(&["--name-status"])?;
    let raw = with(&["--raw"])?;
    let full = with(&[])?;
    let status_of = |file: &str| {
        let letter = names.lines().find_map(|l| l.split_once('\t').filter(|(_, p)| *p == file).map(|(s, _)| s)).unwrap_or("M");
        match letter.chars().next() {
            Some('A') => "added",
            Some('D') => "deleted",
            _ => "modified",
        }
    };
    let files = counts
        .lines()
        .filter_map(|line| {
            let mut parts = line.splitn(3, '\t');
            let (added, removed, file) = (parts.next()?, parts.next()?, parts.next()?);
            Some(ChangedFile { path: file.to_string(), status: status_of(file).to_string(), additions: added.parse().ok(), deletions: removed.parse().ok() })
        })
        .collect();
    let cut = full.len() > MAX_PATCH;
    // `:100644 160000 …`: a repository inside the repository, of which a diff shows a commit's name and nothing else
    let gitlink = raw.lines().any(|l| l.split_whitespace().take(2).any(|mode| mode.trim_start_matches(':') == "160000"));
    let blocked = if gitlink {
        Some("It adds or changes a repository inside the repository (a submodule), whose content can't be shown here.")
    } else if full.contains('\0') {
        Some("It has content that isn't text, which can't be shown here.")
    } else if cut {
        Some("It is too long to be shown whole here.")
    } else {
        None
    };
    let mut patch = if cut {
        let mut end = MAX_PATCH;
        while !full.is_char_boundary(end) {
            end -= 1;
        }
        full[..end].to_string()
    } else {
        full.clone()
    };
    if patch.contains('\0') {
        patch = patch.replace('\0', "\u{2400}");
    }
    Ok(Change { files, patch, cut, committed: false, mark: mark_of(&full), blocked: blocked.map(str::to_string), folder: String::new() })
}

fn push_error(e: String) -> AppError {
    let low = e.to_ascii_lowercase();
    if low.contains("stale info") || low.contains("non-fast-forward") || low.contains("fetch first") || low.contains("[rejected]") {
        AppError::new("moved", "The branch moved on its host while pushing, so nothing was pushed. Refresh the pull request and push again.")
    } else {
        AppError::new("git", format!("Couldn't push: {e}"))
    }
}

/// `origin` must lead to the repository and nowhere else: one address, and no other one for pushing.
fn one_push_target(path: &Path, connector: &Connector, repo: &str) -> Result<()> {
    let urls = git(path, &["config", "--get-all", "remote.origin.url"]).unwrap_or_default();
    if urls.lines().count() != 1 {
        return Err(AppError::new("git", "This clone's origin has several addresses: LeafDiff pushes only to a single one"));
    }
    // None set: git answers with an error
    let push = git(path, &["config", "--get-all", "remote.origin.pushurl"]).unwrap_or_default();
    for url in push.lines() {
        if repo_of_remote(url, connector).as_deref() != Some(repo.to_ascii_lowercase().as_str()) {
            return Err(AppError::new("git", format!("This clone pushes origin to {url}, which isn't {repo}: nothing was pushed")));
        }
    }
    Ok(())
}

/// Commits what the fix changed as one commit on `base` and pushes it to `branch` on origin, while that branch is still
/// at `base`. Whatever the agent committed itself is folded into that one commit: none of its history is pushed. The
/// commit's hash.
/// Commits the checkout's change as one commit on `base`, puts it on `onto` (the branch's head as its host says,
/// when it got new commits since `base`) and pushes it to `branch`, only while the branch is at `onto`.
pub(crate) fn commit_and_push(path: &Path, base: &str, onto: &str, branch: &str, message: &str) -> Result<String> {
    git(path, &["add", "--all"]).map_err(git_error)?;
    // Back on the commit it started from, with everything staged: the agent's own commits, if any, are gone as
    // commits and stay as content
    git(path, &["reset", "--soft", base]).map_err(|e| git_error(format!("The checkout can't go back to the commit the fix started from: {e}")))?;
    // Succeeds when nothing differs
    if git(path, &["diff", "--cached", "--quiet", base, "--"]).is_ok() {
        return Err(AppError::new("nothing", "The fix changed nothing: there is nothing to push"));
    }
    git(path, &["commit", "--no-verify", "--quiet", "-m", message]).map_err(|e| git_error(format!("Couldn't commit: {e}")))?;
    let head = git(path, &["rev-parse", "HEAD"]).map_err(git_error)?;
    // One commit, with `base` as its only parent: not a merge, and nothing between the two
    let parent = git(path, &["rev-parse", "HEAD^"]).map_err(git_error)?;
    let between = git(path, &["rev-list", "--count", &format!("{base}..HEAD")]).map_err(git_error)?;
    let merge = git(path, &["rev-parse", "--verify", "--quiet", "HEAD^2"]).is_ok();
    if !parent.eq_ignore_ascii_case(base) || between != "1" || merge {
        return Err(AppError::new("git", "What would be pushed isn't one commit on the commit the fix started from: nothing was pushed"));
    }
    let committed = head;
    let elsewhere = !onto.eq_ignore_ascii_case(base);
    // Back as it was, the change staged on `base`, when it can't go on the new commits or isn't pushed
    let restore = |why: AppError| {
        let _ = git(path, &["cherry-pick", "--abort"]);
        let _ = git(path, &["checkout", "--detach", "--quiet", "--force", &committed]);
        let _ = git(path, &["reset", "--soft", base]);
        why
    };
    let head = if !elsewhere {
        committed.clone()
    } else {
        let fetched = git(path, &["fetch", "--no-tags", "origin", &format!("refs/heads/{branch}")]);
        if fetched.is_err() || git(path, &["cat-file", "-e", &format!("{onto}^{{commit}}")]).is_err() {
            return Err(restore(AppError::new("moved", "The branch's new commits couldn't be fetched: nothing was pushed. Refresh the pull request and try again.")));
        }
        git(path, &["checkout", "--detach", "--quiet", onto]).map_err(|e| restore(git_error(format!("Couldn't go to the branch's new commits: {e}"))))?;
        if let Err(e) = git(path, &["cherry-pick", "--allow-empty", "--keep-redundant-commits", &committed]) {
            let low = e.to_ascii_lowercase();
            return Err(restore(if low.contains("conflict") {
                AppError::new("conflict", "The branch got new commits that conflict with this change: nothing was pushed. It stays here: discard it and ask again on the new commits.")
            } else {
                git_error(format!("Couldn't put the change on the branch's new commits: {e}"))
            }));
        }
        let moved = git(path, &["rev-parse", "HEAD"]).map_err(git_error)?;
        let parent = git(path, &["rev-parse", "HEAD^"]).map_err(git_error)?;
        if !parent.eq_ignore_ascii_case(onto) || git(path, &["diff", "--quiet", onto, "HEAD", "--"]).is_ok() {
            return Err(restore(AppError::new("nothing", "The branch's new commits already hold this change: there is nothing to push")));
        }
        moved
    };
    let target = format!("HEAD:refs/heads/{branch}");
    // Only while the branch is at `onto` on the host: the push then adds this one commit to it, and can neither make a
    // branch nor move one that someone else pushed to
    let lease = format!("--force-with-lease=refs/heads/{branch}:{onto}");
    if let Err(e) = git(path, &["push", "--no-verify", "--no-follow-tags", "--no-recurse-submodules", &lease, "origin", &target]) {
        let why = push_error(e);
        // Put on the new commits but refused: the change goes back to where it was, as after a conflict
        return Err(if elsewhere { restore(why) } else { why });
    }
    Ok(head)
}

/// Puts the checkout back on `base` and removes what the fix added, ignored files and folders with a repository of
/// their own included (they would never show as changes, and a later review would read them).
pub(crate) fn discard(path: &Path, base: &str) -> Result<()> {
    git(path, &["reset", "--hard", "--quiet", base]).map_err(git_error)?;
    git(path, &["clean", "-ffdx", "--quiet"]).map_err(git_error)?;
    Ok(())
}

/// The pull request's checkout in its clone, once git says it is one of the clone's worktrees; None when it is gone.
fn checkout_of(clone: &Path, connector: &Connector, repo: &str, number: u64) -> Result<Option<PathBuf>> {
    let clone = check_clone(clone, connector, repo)?;
    let path = checkout_path(&clone, number);
    Ok((path.exists() && is_worktree_of(&clone, &path)).then_some(path))
}

fn gone() -> AppError {
    AppError::new("git", "The pull request's checkout is gone, or is no longer a checkout of its own: discard this fix")
}

fn clone_of(db: &Db, connector: &Connector, repo: &str) -> Result<String> {
    db.clone_of(&connector.id, repo)?.ok_or_else(|| AppError::new("noClone", format!("Link {repo} to a local clone in Settings › Repositories first")))
}

/// Whether LeafDiff may push to the pull request's branch: open, and not from a fork.
fn pushable(detail: &PrDetail) -> Result<()> {
    if detail.state != "OPEN" {
        return Err(AppError::new("closed", "This pull request is closed: there is nothing to fix on it"));
    }
    if detail.cross_repository {
        return Err(AppError::new("fork", "This pull request comes from a fork: LeafDiff can't push to its branch"));
    }
    check_branch(&detail.head_ref).map_err(|_| AppError::invalid("The pull request's branch has a name the app can't use"))
}

async fn none_going(http: &reqwest::Client, connector: &Connector, repo: &str, number: u64, what: &str) -> Result<()> {
    if sprocket::run_going(http, connector, repo, number).await? {
        return Err(AppError::new("busy", format!("An agent is working on this pull request: {what}")));
    }
    Ok(())
}

/// One line or several, with nothing that hides or reorders text
fn commit_message(raw: &str) -> Result<String> {
    let message = raw.replace("\r\n", "\n").trim().to_string();
    let odd = |c: char| c != '\n' && c != '\t' && (c.is_control() || sprocket::hidden(c));
    if message.is_empty() || message.chars().count() > MAX_MESSAGE || message.chars().any(odd) {
        return Err(AppError::invalid(format!("A commit message has 1 to {MAX_MESSAGE} characters")));
    }
    Ok(message)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartFix {
    workflow: String,
    pull_request: PullRequest,
    started_by: String,
    /// What is fixed: `finding:12`, `thread:<id>`
    item: String,
    /// A few words for it, shown while it is fixed and proposed as the commit's message
    title: String,
    /// What the agent is asked: the finding or the comments, and what you added
    request: String,
    /// LeafDiff pushes the change itself once the agent is done (Ask for a change, on the pull request's branch)
    #[serde(default)]
    push_when_done: bool,
    /// Pushed by itself on a pull request that isn't yours: said in so many words
    #[serde(default)]
    not_mine: bool,
    /// Another change on top of the one waiting, whose agent is done: the same fix goes on
    #[serde(default)]
    again: bool,
}

/// Whether the pull request is the connector's user's
fn mine(detail: &PrDetail, connector: &Connector) -> bool {
    detail.author.as_deref().is_some_and(|a| a.eq_ignore_ascii_case(&connector.login))
}

/// May LeafDiff push the change by itself once its agent is done: on your pull request, or on someone else's when
/// you said so
fn may_push_when_done(mine: bool, not_mine: bool) -> Result<()> {
    if mine || not_mine {
        Ok(())
    } else {
        Err(AppError::new("notMine", "This pull request isn't yours: ask for the change on this computer, or say that it goes on someone else's branch"))
    }
}

/// The fix going on or waiting on a pull request, if any.
#[tauri::command]
pub fn fix_get(db: tauri::State<'_, Db>, connector: String, repo: String, number: u64) -> Result<Option<Fix>> {
    let connector = connector_for(&db, &connector, &repo, number)?;
    db.fix(&pr_key(&connector, &repo, number))
}

/// Starts a fix: the checkout at the pull request's head and unchanged, then Sprocket's workflow on it with the
/// request. Refused on a closed pull request, one from a fork, and while anything runs or waits on it.
#[tauri::command]
pub async fn fix_start(
    http: tauri::State<'_, SprocketHttp>,
    forge_http: tauri::State<'_, reqwest::Client>,
    cache: tauri::State<'_, Cache>,
    db: tauri::State<'_, Db>,
    working: tauri::State<'_, Working>,
    fix: StartFix,
) -> Result<Value> {
    sprocket::valid_name(&fix.workflow, "workflow")?;
    crate::db::check_item(&fix.item)?;
    let request = fix.request.trim();
    if request.is_empty() || request.chars().count() > MAX_REQUEST {
        return Err(AppError::invalid(format!("What to fix has 1 to {MAX_REQUEST} characters")));
    }
    let title: String = sprocket::clean_title(&fix.title).chars().take(MAX_TITLE).collect();
    let pr = &fix.pull_request;
    let connector = connector_for(&db, &pr.connector, &pr.repo, pr.number)?;
    let key = pr_key(&connector, &pr.repo, pr.number);
    // From the look at what goes on here to the run started: nothing else starts on this pull request meanwhile
    let _one_at_a_time = working.claim(&key)?;
    let mut waiting = db.fix(&key)?;
    // A change already pushed waits on nothing: the card left open is let go
    if !fix.again && waiting.as_ref().is_some_and(|w| w.pushed_sha.is_some()) {
        db.remove_fix(&key)?;
        waiting = None;
    }
    let base = match (&waiting, fix.again) {
        (Some(w), true) if w.pushed_sha.is_none() => Some(w.base_sha.clone()),
        (None, false) => None,
        (Some(_), true) => return Err(AppError::new("notFound", "That change was pushed: ask for a new one")),
        (None, true) => return Err(AppError::new("notFound", "No change waits on this pull request any more")),
        (Some(_), false) => return Err(AppError::new("fixPending", "A fix is already going or waiting on this pull request: push or discard it first")),
    };
    none_going(&http, &connector, &pr.repo, pr.number, "wait for it to end, or stop it").await?;
    // As its host describes it now, not as the interface last read it
    let detail = read_detail(&forge_http, &cache, &connector, &pr.repo, pr.number).await?;
    pushable(&detail)?;
    if !detail.head_sha.eq_ignore_ascii_case(&pr.head_sha) || detail.base_ref != pr.base_ref {
        return Err(AppError::new("moved", "The pull request has changed on its host: refresh it"));
    }
    let mine = mine(&detail, &connector);
    if fix.push_when_done {
        may_push_when_done(mine, fix.not_mine)?;
    }
    // Not busy: the checkout must be at the head, and have nothing of its own (`prepare` refuses it otherwise). Another
    // change goes on the one waiting: the checkout stays as it is, at the commit that one started from
    let (_, checkout) = pr.checkout(&db, base.is_some()).await?;
    if checkout.stale || base.as_deref().is_some_and(|b| !b.eq_ignore_ascii_case(&checkout.head_sha)) {
        return Err(AppError::new("busy", "The checkout isn't at the pull request's head: discard the change waiting, or try again when its agent has ended"));
    }
    // Kept before the run starts: whatever happens next, the checkout is known to hold a fix
    db.set_fix(&key, None, &checkout.head_sha, &fix.item, &title)?;
    db.set_fix_push(&key, fix.push_when_done.then_some((connector.id.as_str(), pr.repo.as_str(), pr.number, mine)))?;
    let body = json!({
        "workflow": fix.workflow,
        "pullRequest": pr.json(&connector, &checkout)?,
        "folder": checkout.folder,
        "startedBy": format!("{}: {}", sprocket::SENDER, fix.started_by.trim()),
        "request": request,
    });
    match sprocket::send(&http, &sprocket::connection()?, Method::POST, "/v1/runs", Some(body)).await {
        Ok(run) => {
            db.set_fix(&key, run["id"].as_str(), &checkout.head_sha, &fix.item, &title)?;
            crate::status::started(&db, &key, &run, "fix");
            Ok(run)
        }
        Err(e) => {
            // Forgotten only once Sprocket says nothing runs here: an answer that got lost may hide a run that started.
            // Another change keeps the one waiting, as it was
            if matches!(sprocket::run_going(&http, &connector, &pr.repo, pr.number).await, Ok(false)) {
                match waiting {
                    Some(w) => {
                        db.set_fix(&key, w.run_id.as_deref(), &w.base_sha, &w.item, &w.title)?;
                        db.set_fix_push(&key, None)?;
                    }
                    None => db.remove_fix(&key)?,
                }
            }
            Err(e)
        }
    }
}

/// What the fix changed, to read before pushing it. Not while its agent works: reading it touches git's index.
#[tauri::command]
pub async fn fix_change(http: tauri::State<'_, SprocketHttp>, db: tauri::State<'_, Db>, connector: String, repo: String, number: u64) -> Result<Change> {
    let connector = connector_for(&db, &connector, &repo, number)?;
    let fix = db.fix(&pr_key(&connector, &repo, number))?.ok_or_else(|| AppError::new("notFound", "No fix on this pull request"))?;
    check_sha(&fix.base_sha)?;
    none_going(&http, &connector, &repo, number, "its change shows once it has ended").await?;
    let clone = clone_of(&db, &connector, &repo)?;
    blocking(move || {
        let _one_at_a_time = GIT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let path = checkout_of(Path::new(&clone), &connector, &repo, number)?.ok_or_else(gone)?;
        Ok(Change { folder: path.to_string_lossy().replace('/', "\\"), ..change_of(&path, &fix.base_sha)? })
    })
    .await
}

/// The commit a change was pushed as, to read once it is: from the pull request's checkout, where it was made.
#[tauri::command]
pub async fn fix_pushed_change(db: tauri::State<'_, Db>, connector: String, repo: String, number: u64, sha: String) -> Result<Change> {
    let connector = connector_for(&db, &connector, &repo, number)?;
    check_sha(&sha)?;
    let clone = clone_of(&db, &connector, &repo)?;
    blocking(move || {
        let _one_at_a_time = GIT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let path = checkout_of(Path::new(&clone), &connector, &repo, number)?.ok_or_else(gone)?;
        let here = git(&path, &["cat-file", "-e", &format!("{sha}^{{commit}}")]).is_ok();
        if !here {
            return Err(AppError::new("notFound", "The checkout no longer has this commit: read it on the pull request"));
        }
        Ok(Change { folder: path.to_string_lossy().replace('/', "\\"), ..commit_change(&path, &sha)? })
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pushed {
    sha: String,
    branch: String,
}

/// Commits the change you were shown (`mark`) and pushes it to the pull request's branch. Only once its agent has
/// ended, on an open pull request of the repository itself, still at the commit the fix started from.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn fix_push(
    http: tauri::State<'_, SprocketHttp>,
    forge_http: tauri::State<'_, reqwest::Client>,
    cache: tauri::State<'_, Cache>,
    db: tauri::State<'_, Db>,
    working: tauri::State<'_, Working>,
    connector: String,
    repo: String,
    number: u64,
    message: String,
    mark: String,
) -> Result<Pushed> {
    let connector = connector_for(&db, &connector, &repo, number)?;
    let key = pr_key(&connector, &repo, number);
    let _one_at_a_time = working.claim(&key)?;
    let fix = db.fix(&key)?.ok_or_else(|| AppError::new("notFound", "No fix on this pull request"))?;
    check_sha(&fix.base_sha)?;
    let message = commit_message(&message)?;
    none_going(&http, &connector, &repo, number, "push once it has ended").await?;
    if fix.pushed_sha.is_some() {
        return Err(AppError::new("nothing", "This change was pushed already"));
    }
    let detail = read_detail(&forge_http, &cache, &connector, &repo, number).await?;
    pushable(&detail)?;
    // New commits on the branch since: the change goes on them
    check_sha(&detail.head_sha)?;
    let clone = clone_of(&db, &connector, &repo)?;
    let (branch, base, onto) = (detail.head_ref.clone(), fix.base_sha.clone(), detail.head_sha.clone());
    let (c, r) = (connector.clone(), repo.clone());
    let sha = blocking(move || {
        let _one_at_a_time = GIT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let path = checkout_of(Path::new(&clone), &c, &r, number)?.ok_or_else(gone)?;
        one_push_target(&path, &c, &r)?;
        let change = change_of(&path, &base)?;
        if change.mark != mark {
            return Err(AppError::new("changed", "The change is no longer the one shown: read it again before pushing"));
        }
        if let Some(why) = change.blocked {
            return Err(AppError::new("blocked", format!("{why} Push it yourself from the checkout once you have read it there, or discard it.")));
        }
        commit_and_push(&path, &base, &onto, &branch, &message)
    })
    .await?;
    db.remove_fix(&key)?;
    Ok(Pushed { sha, branch: detail.head_ref })
}

/// The commit message of a change pushed by itself: its title, as the interface proposes it for a fix
fn message_for(title: &str) -> String {
    let title = title.trim();
    commit_message(if title.is_empty() { "Change asked in LeafDiff" } else { title }).unwrap_or_else(|_| "Change asked in LeafDiff".into())
}

/// Pushes one change asked to be pushed when its agent is done. `Err`: why it wasn't, kept on the change.
async fn push_one(forge_http: &reqwest::Client, cache: &Cache, db: &Db, working: &Working, item: &crate::db::ToPush) -> Result<String> {
    let connector = connector_for(db, &item.connector, &item.repo, item.number)?;
    let key = pr_key(&connector, &item.repo, item.number);
    let _one_at_a_time = working.claim(&key)?;
    let fix = db.fix(&key)?.ok_or_else(|| AppError::new("notFound", "No fix on this pull request"))?;
    check_sha(&fix.base_sha)?;
    if item.state != "passed" {
        return Err(AppError::new("ended", format!("The agent didn't finish ({}): nothing was pushed", item.state)));
    }
    let detail = read_detail(forge_http, cache, &connector, &item.repo, item.number).await?;
    pushable(&detail)?;
    check_sha(&detail.head_sha)?;
    // On someone else's branch, never on top of what they pushed since: that is for you to look at first
    if !fix.mine && !detail.head_sha.eq_ignore_ascii_case(&fix.base_sha) {
        return Err(AppError::new("moved", "The branch got new commits since the change was asked. As the pull request isn't yours, it wasn't pushed on them: read it, then push it or discard it."));
    }
    let clone = clone_of(db, &connector, &item.repo)?;
    let (branch, base, onto, message) = (detail.head_ref.clone(), fix.base_sha.clone(), detail.head_sha.clone(), message_for(&fix.title));
    let (c, r, number) = (connector.clone(), item.repo.clone(), item.number);
    blocking(move || {
        let _one_at_a_time = GIT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let path = checkout_of(Path::new(&clone), &c, &r, number)?.ok_or_else(gone)?;
        one_push_target(&path, &c, &r)?;
        let change = change_of(&path, &base)?;
        if change.files.is_empty() && !change.committed {
            return Err(AppError::new("nothing", "The agent changed nothing: there is nothing to push"));
        }
        if let Some(why) = change.blocked {
            return Err(AppError::new("blocked", format!("{why} So it wasn't pushed: read it in the checkout and push it yourself, or discard it.")));
        }
        commit_and_push(&path, &base, &onto, &branch, &message)
    })
    .await
}

/// Pushes the changes asked to be pushed when their agent is done, now that it is: each pushed, or kept with why it
/// wasn't. Whether anything changed.
pub(crate) async fn push_ended(forge_http: &reqwest::Client, cache: &Cache, db: &Db, working: &Working) -> Result<bool> {
    let mut changed = false;
    for item in db.fixes_to_push()? {
        let outcome = push_one(forge_http, cache, db, working, &item).await;
        match outcome {
            Ok(sha) => db.set_fix_pushed(&item.pr_key, None, Some(&sha))?,
            // Busy with something else right now: tried again on the next look
            Err(e) if e.kind == "busy" => continue,
            Err(e) => db.set_fix_pushed(&item.pr_key, Some(&e.message), None)?,
        }
        changed = true;
    }
    Ok(changed)
}

/// Forgets a change once it was pushed by itself: the checkout stays at the pushed commit.
#[tauri::command]
pub fn fix_close(db: tauri::State<'_, Db>, connector: String, repo: String, number: u64) -> Result<()> {
    let connector = connector_for(&db, &connector, &repo, number)?;
    let key = pr_key(&connector, &repo, number);
    match db.fix(&key)? {
        Some(fix) if fix.pushed_sha.is_some() => db.remove_fix(&key),
        Some(_) => Err(AppError::invalid("This change wasn't pushed: push it or discard it")),
        None => Ok(()),
    }
}

/// Drops the fix: the checkout goes back to the commit it started from, and what the agent added is removed.
#[tauri::command]
pub async fn fix_discard(
    http: tauri::State<'_, SprocketHttp>,
    db: tauri::State<'_, Db>,
    working: tauri::State<'_, Working>,
    connector: String,
    repo: String,
    number: u64,
) -> Result<()> {
    let connector = connector_for(&db, &connector, &repo, number)?;
    let key = pr_key(&connector, &repo, number);
    let _one_at_a_time = working.claim(&key)?;
    let Some(fix) = db.fix(&key)? else { return Ok(()) };
    none_going(&http, &connector, &repo, number, "stop it first").await?;
    check_sha(&fix.base_sha)?;
    if let Some(clone) = db.clone_of(&connector.id, &repo)? {
        let (c, r, base) = (connector.clone(), repo.clone(), fix.base_sha.clone());
        blocking(move || {
            let _one_at_a_time = GIT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            match checkout_of(Path::new(&clone), &c, &r, number)? {
                Some(path) => discard(&path, &base),
                None => Ok(()),
            }
        })
        .await?;
    }
    db.remove_fix(&key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::checkout::prepare;
    use crate::forge::Kind;

    fn github() -> Connector {
        Connector { id: "c1".into(), kind: Kind::Github, name: "GitHub".into(), web: "https://github.com".into(), login: "luc".into() }
    }

    /// git as anyone would run it, with the hooks the repository says: what `checkout::git` must never be
    fn plain_git(dir: &Path, args: &[&str]) {
        let done = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
        assert!(done.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&done.stderr));
    }

    #[test]
    fn takes_commit_messages_of_plain_text_only() {
        assert_eq!(commit_message("  Fix: pin the digest\r\n\r\nIn three files  ").unwrap(), "Fix: pin the digest\n\nIn three files");
        for bad in ["", "  \n ", "a\u{202E}b", "a\u{0007}b"] {
            assert!(commit_message(bad).is_err(), "{bad:?}");
        }
        assert!(commit_message(&"x".repeat(MAX_MESSAGE + 1)).is_err());
        assert_eq!(mark_of("a"), mark_of("a"));
        assert_ne!(mark_of("a"), mark_of("b"));
    }

    #[test]
    fn pushes_by_itself_on_your_pull_request_or_when_told_it_is_someone_elses() {
        assert!(may_push_when_done(true, false).is_ok());
        assert!(may_push_when_done(false, true).is_ok());
        assert_eq!(may_push_when_done(false, false).unwrap_err().kind, "notMine");
        assert_eq!(message_for("  Pin the digest  "), "Pin the digest");
        assert_eq!(message_for(" "), "Change asked in LeafDiff");
    }

    #[test]
    fn one_step_at_a_time_on_a_pull_request() {
        let working = Working::default();
        let first = working.claim("github.com/acme/shop#7").unwrap();
        assert_eq!(working.claim("github.com/acme/shop#7").err().unwrap().kind, "busy");
        assert!(working.claim("github.com/acme/shop#8").is_ok());
        drop(first);
        assert!(working.claim("github.com/acme/shop#7").is_ok());
    }

    #[test]
    fn pushes_only_to_an_open_pull_request_of_the_repository_itself() {
        let detail = |state: &str, fork: bool, branch: &str| PrDetail {
            connector: "c1".into(),
            repo: "acme/shop".into(),
            number: 7,
            title: "t".into(),
            body: String::new(),
            url: String::new(),
            state: state.into(),
            draft: false,
            author: None,
            head_ref: branch.into(),
            head_sha: "a".repeat(40),
            base_ref: "main".into(),
            cross_repository: fork,
            additions: 0,
            deletions: 0,
            changed_files: 0,
            created_at: String::new(),
            updated_at: String::new(),
            review_decision: None,
            reviewers: vec![],
            checks: None,
            threads: vec![],
            conversation: vec![],
            warnings: vec![],
        };
        assert!(pushable(&detail("OPEN", false, "feature/pin")).is_ok());
        assert_eq!(pushable(&detail("MERGED", false, "feature")).unwrap_err().kind, "closed");
        assert_eq!(pushable(&detail("OPEN", true, "feature")).unwrap_err().kind, "fork");
        for branch in ["--force", "a..b", "x y", "+main", ""] {
            assert!(pushable(&detail("OPEN", false, branch)).is_err(), "{branch:?}");
        }
    }

    /// A real clone with a pull request ref, in a temporary folder, whose hooks are a folder of the repository (as
    /// husky does). The checkout is made and the fix read, committed, pushed and discarded with no hook run; what the
    /// agent committed itself is pushed as one commit of yours; a branch that moved refuses the push.
    #[test]
    fn reads_pushes_and_discards_a_fix() {
        let root = std::env::temp_dir().join(format!("prr-fix-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let origin = root.join("origin");
        let clone = root.join("clone");
        let marker = root.join("hook-fired.txt");
        std::fs::create_dir_all(origin.join(".hooks")).unwrap();
        let run = |dir: &Path, args: &[&str]| git(dir, args).unwrap();
        run(&origin, &["init", "--quiet", "--initial-branch=main"]);
        run(&origin, &["config", "user.email", "t@example.com"]);
        run(&origin, &["config", "user.name", "T"]);
        // Every hook git may run for what happens here, written by the pull request's author
        let script = format!("#!/bin/sh\necho \"$0\" >> '{}'\n", marker.to_string_lossy().replace('\\', "/"));
        let hooks = ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "pre-push", "post-checkout", "post-index-change", "reference-transaction", "pre-auto-gc"];
        for hook in hooks {
            std::fs::write(origin.join(".hooks").join(hook), &script).unwrap();
        }
        std::fs::write(origin.join("a.txt"), "one\n").unwrap();
        std::fs::write(origin.join(".gitignore"), "*.log\n").unwrap();
        run(&origin, &["add", "."]);
        for hook in hooks {
            run(&origin, &["update-index", "--chmod=+x", &format!(".hooks/{hook}")]);
        }
        run(&origin, &["commit", "--quiet", "-m", "one"]);
        run(&origin, &["checkout", "--quiet", "-b", "feature"]);
        std::fs::write(origin.join("a.txt"), "two\n").unwrap();
        run(&origin, &["commit", "--quiet", "-am", "two"]);
        let first = run(&origin, &["rev-parse", "HEAD"]);
        run(&origin, &["update-ref", "refs/pull/7/head", &first]);
        // Not the branch checked out there, so it takes a push
        run(&origin, &["checkout", "--quiet", "main"]);
        run(&root, &["clone", "--quiet", &origin.to_string_lossy(), &clone.to_string_lossy()]);
        run(&clone, &["config", "user.email", "me@example.com"]);
        run(&clone, &["config", "user.name", "Me"]);
        run(&clone, &["config", "core.hooksPath", ".hooks"]);
        let real = origin.to_string_lossy().replace('\\', "/");
        run(&clone, &["remote", "set-url", "origin", "https://github.com/acme/shop.git"]);
        run(&clone, &["config", &format!("url.{real}.insteadOf"), "https://github.com/acme/shop.git"]);
        assert!(!marker.exists(), "a hook ran while the test was set up, through `checkout::git`");

        // These hooks do run here when nothing stops them
        plain_git(&clone, &["commit", "--quiet", "--allow-empty", "-m", "control"]);
        let fired = std::fs::read_to_string(&marker).expect("the hooks of this test don't run on this computer, so it proves nothing");
        assert!(fired.contains("pre-commit"), "{fired}");
        std::fs::remove_file(&marker).unwrap();

        let made = prepare(&clone, &github(), "acme/shop", 7, &first, "main", false).unwrap();
        let path = PathBuf::from(&made.folder);
        assert_eq!(change_of(&path, &first).unwrap().files, vec![]);
        assert!(!marker.exists(), "a hook of the repository ran while the checkout was made or read: {:?}", std::fs::read_to_string(&marker));

        // The agent's work, with commits it wasn't to make: a secret added then removed, then the fix itself
        std::fs::write(path.join("secret.txt"), "token\n").unwrap();
        run(&path, &["add", "."]);
        run(&path, &["commit", "--quiet", "-m", "agent: oops"]);
        std::fs::remove_file(path.join("secret.txt")).unwrap();
        run(&path, &["commit", "--quiet", "-am", "agent: tidy"]);
        // and a merge of another branch of yours, which would bring its commits along
        run(&path, &["merge", "--quiet", "--no-ff", "-m", "agent: merge", "main"]);
        assert_eq!(run(&path, &["rev-list", "--count", &format!("{first}..HEAD")]), "4");
        std::fs::write(path.join("a.txt"), "three\n").unwrap();
        std::fs::write(path.join("new file.txt"), "hello\n").unwrap();
        std::fs::write(path.join("build.log"), "ignored\n").unwrap();
        let change = change_of(&path, &first).unwrap();
        assert_eq!(
            change.files,
            vec![
                ChangedFile { path: "a.txt".into(), status: "modified".into(), additions: Some(1), deletions: Some(1) },
                ChangedFile { path: "new file.txt".into(), status: "added".into(), additions: Some(1), deletions: Some(0) },
            ]
        );
        assert!(change.patch.contains("+three") && change.patch.contains("+hello") && !change.cut && change.committed && change.blocked.is_none(), "{}", change.patch);
        // Read again unchanged: the same mark
        assert_eq!(change_of(&path, &first).unwrap().mark, change.mark);

        let pushed = commit_and_push(&path, &first, &first, "feature", "Fix: three").unwrap();
        assert_eq!(run(&origin, &["rev-parse", "feature"]), pushed);
        // One commit of yours on the commit it started from: none of the agent's history went
        assert_eq!(run(&origin, &["log", "--format=%s|%an|%P", &format!("{first}..feature")]), format!("Fix: three|Me|{first}"));
        assert_eq!(run(&origin, &["show", "feature:new file.txt"]), "hello");
        assert!(git(&origin, &["show", "feature:build.log"]).is_err());
        assert!(!marker.exists(), "a hook of the repository ran while committing or pushing: {:?}", std::fs::read_to_string(&marker));
        // Its diff, read once pushed: the commit against its parent, the agent's history left out
        let shown = commit_change(&path, &pushed).unwrap();
        assert_eq!(shown.files, change.files);
        assert_eq!(shown.mark, change.mark);
        assert!(!shown.committed && shown.blocked.is_none());
        // Nothing changed since: nothing to push
        assert_eq!(commit_and_push(&path, &pushed, &pushed, "feature", "x").unwrap_err().kind, "nothing");
        // Asked again from the commit it started from, as after an answer that got lost: the branch has moved on
        assert_eq!(commit_and_push(&path, &first, &first, "feature", "again").unwrap_err().kind, "moved");
        assert_eq!(run(&origin, &["rev-parse", "feature"]), pushed);

        // Someone pushed to the branch meanwhile: refused while it is taken for still at the fix's start
        run(&origin, &["checkout", "--quiet", "feature"]);
        std::fs::write(origin.join("b.txt"), "theirs\n").unwrap();
        run(&origin, &["add", "."]);
        run(&origin, &["commit", "--quiet", "-m", "theirs"]);
        let theirs = run(&origin, &["rev-parse", "HEAD"]);
        run(&origin, &["checkout", "--quiet", "main"]);
        discard(&path, &pushed).unwrap();
        std::fs::write(path.join("a.txt"), "four\n").unwrap();
        assert_eq!(commit_and_push(&path, &pushed, &pushed, "feature", "Fix: four").unwrap_err().kind, "moved");
        assert_eq!(run(&origin, &["rev-parse", "feature"]), theirs);
        // Nor does it make a branch that isn't there
        assert_eq!(commit_and_push(&path, &pushed, &pushed, "no-such-branch", "Fix: four").unwrap_err().kind, "moved");
        assert!(git(&origin, &["rev-parse", "--verify", "--quiet", "refs/heads/no-such-branch"]).is_err());

        // Told of their commit, the change goes on it: one commit of yours on theirs
        let four = commit_and_push(&path, &pushed, &theirs, "feature", "Fix: four").unwrap();
        assert_eq!(run(&origin, &["rev-parse", "feature"]), four);
        assert_eq!(run(&origin, &["log", "--format=%s|%P", &format!("{theirs}..feature")]), format!("Fix: four|{theirs}"));
        assert_eq!(run(&origin, &["show", "feature:b.txt"]), "theirs");
        assert_eq!(run(&origin, &["show", "feature:a.txt"]), "four");

        // Their new commit conflicts with the change: nothing pushed, and the change stays as it was, on its start
        run(&origin, &["checkout", "--quiet", "feature"]);
        std::fs::write(origin.join("a.txt"), "theirs again\n").unwrap();
        run(&origin, &["commit", "--quiet", "-am", "theirs again"]);
        let again = run(&origin, &["rev-parse", "HEAD"]);
        run(&origin, &["checkout", "--quiet", "main"]);
        std::fs::write(path.join("a.txt"), "five\n").unwrap();
        let conflict = commit_and_push(&path, &four, &again, "feature", "Fix: five").unwrap_err();
        assert_eq!(conflict.kind, "conflict", "{}", conflict.message);
        assert_eq!(run(&origin, &["rev-parse", "feature"]), again);
        assert_eq!(run(&path, &["rev-parse", "HEAD"]), four);
        assert_eq!(std::fs::read_to_string(path.join("a.txt")).unwrap().trim(), "five");
        assert!(change_of(&path, &four).unwrap().patch.contains("+five"));

        // Put on commits the branch has since moved past: the push is refused, and the change goes back as it was
        discard(&path, &four).unwrap();
        std::fs::write(path.join("c.txt"), "c\n").unwrap();
        let stale = commit_and_push(&path, &four, &theirs, "feature", "Fix: c").unwrap_err();
        assert_eq!(stale.kind, "moved", "{}", stale.message);
        assert_eq!(run(&origin, &["rev-parse", "feature"]), again);
        assert_eq!(run(&path, &["rev-parse", "HEAD"]), four);
        assert!(change_of(&path, &four).unwrap().patch.contains("+c"));
        let (pushed, theirs) = (four, again);

        // A merge the agent left unfinished would make the commit a merge: refused, nothing committed or pushed
        discard(&path, &pushed).unwrap();
        run(&path, &["merge", "--quiet", "--no-ff", "--no-commit", "main"]);
        std::fs::write(path.join("a.txt"), "five\n").unwrap();
        let unfinished = commit_and_push(&path, &pushed, &pushed, "feature", "Fix: five").unwrap_err();
        assert_eq!(unfinished.kind, "git", "{}", unfinished.message);
        assert_eq!(run(&path, &["rev-parse", "HEAD"]), pushed);
        assert_eq!(run(&origin, &["rev-parse", "feature"]), theirs);

        // A second address to push to, somewhere else: refused before anything is committed
        run(&clone, &["config", "remote.origin.pushurl", "https://github.com/evil/shop.git"]);
        assert!(one_push_target(&path, &github(), "acme/shop").unwrap_err().message.contains("evil/shop"));
        run(&clone, &["config", "--unset", "remote.origin.pushurl"]);
        assert!(one_push_target(&path, &github(), "acme/shop").is_ok());

        // What can't be shown whole isn't pushed: content that isn't text, a repository inside the repository
        discard(&path, &pushed).unwrap();
        std::fs::write(path.join("blob.bin"), b"a\0b").unwrap();
        assert!(change_of(&path, &pushed).unwrap().blocked.unwrap().contains("isn't text"));
        discard(&path, &pushed).unwrap();
        std::fs::create_dir_all(path.join("inner")).unwrap();
        run(&path.join("inner"), &["init", "--quiet"]);
        std::fs::write(path.join("inner").join("x.txt"), "x\n").unwrap();
        run(&path.join("inner"), &["add", "."]);
        run(&path.join("inner"), &["-c", "user.email=a@example.com", "-c", "user.name=A", "commit", "--quiet", "-m", "inner"]);
        let inner = change_of(&path, &pushed).unwrap();
        assert!(inner.blocked.as_deref().is_some_and(|why| why.contains("submodule")), "{inner:?}");

        // Discarded: back on the commit it started from, with nothing left of it, ignored files and all
        std::fs::write(path.join("junk.txt"), "x").unwrap();
        std::fs::write(path.join("left.log"), "x").unwrap();
        discard(&path, &pushed).unwrap();
        assert_eq!(run(&path, &["rev-parse", "HEAD"]), pushed);
        assert_eq!(run(&path, &["status", "--porcelain", "--untracked-files=all", "--ignored"]), "");
        assert_eq!(std::fs::read_to_string(path.join("a.txt")).unwrap().trim(), "four");
        assert!(!path.join("inner").exists());

        // Its `.git` file gone, git would climb to the clone and act there: no longer a checkout to work in
        assert!(checkout_of(&clone, &github(), "acme/shop", 7).unwrap().is_some());
        std::fs::remove_file(path.join(".git")).unwrap();
        assert!(checkout_of(&clone, &github(), "acme/shop", 7).unwrap().is_none());
        assert!(!marker.exists(), "a hook of the repository ran: {:?}", std::fs::read_to_string(&marker));
        let _ = std::fs::remove_dir_all(&root);
    }
}
