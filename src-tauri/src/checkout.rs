//! Checkouts: the folder where Sprocket's agents read a pull request's code.
//!
//! Settings › Repositories maps each GitHub repository to a local clone. For a pull request the app makes or updates a
//! git worktree at `<clone>/.claude/worktrees/pr-<number>`, on a detached HEAD at the pull request's head commit, with
//! the base branch fetched as `origin/<baseRef>` (what Sprocket tells agents to diff against). A checkout with changes
//! git doesn't know about is never touched, and one an agent works in is left where it is.
//!
//! git is run with its arguments as a list, never through a shell; every value in them is checked first. And with its
//! hooks off, always: a checkout is someone else's code, and a clone whose hooks are a folder of the repository (as
//! husky sets it up) would run the pull request author's scripts as you, on a mere `status` or `checkout`.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock, mpsc};
use std::time::Duration;

use serde::Serialize;

use crate::db::{Db, RepoFolder};
use crate::error::{AppError, Result};
use crate::forge::{Connector, check_pr, check_repo};
use reqwest::Url;

/// How long a git command may take (a fetch over a slow network) before it is stopped
const GIT_TIMEOUT: Duration = Duration::from_secs(180);

/// One checkout at a time: two fetches or worktree changes on the same clone would trip over git's locks
pub(crate) static GIT_LOCK: Mutex<()> = Mutex::new(());

/// Where git is told to look for its hooks: an empty folder of LeafDiff's, so that none runs.
static NO_HOOKS: OnceLock<PathBuf> = OnceLock::new();

/// Says where that folder is, once, when the app starts. Left unsaid (the tests), it is made in the temporary folder.
pub fn set_no_hooks(dir: PathBuf) {
    let _ = NO_HOOKS.set(dir);
}

/// Makes sure `dir` is there and empty: a folder with a file in it is no place to find no hooks.
pub(crate) fn empty_dir(dir: &Path) -> std::result::Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let mut entries = std::fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    if entries.next().is_some() {
        return Err(format!("{} should be empty (git is told to find its hooks there, so that none runs): empty it", dir.display()));
    }
    Ok(())
}

fn no_hooks() -> std::result::Result<&'static Path, String> {
    let dir = NO_HOOKS.get_or_init(|| std::env::temp_dir().join(format!("leafdiff-no-hooks-{}", std::process::id())));
    empty_dir(dir)?;
    Ok(dir)
}

fn command(program: &str) -> Command {
    let mut command = Command::new(program);
    // Nothing may wait for someone to type: no terminal prompt, no credential window, no askpass helper
    command
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("GIT_ASKPASS", "")
        .env("SSH_ASKPASS_REQUIRE", "never")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // No console window flashing up
        command.creation_flags(0x0800_0000);
    }
    command
}

fn kill_tree(pid: u32) {
    #[cfg(windows)]
    let _ = command("taskkill").args(["/F", "/T", "/PID", &pid.to_string()]).output();
    #[cfg(not(windows))]
    let _ = command("kill").args(["-9", &pid.to_string()]).output();
}

pub(crate) fn git(dir: &Path, args: &[&str]) -> std::result::Result<String, String> {
    let hooks = format!("core.hooksPath={}", no_hooks()?.display());
    let child = command("git")
        // Checkouts sit deep in the clone: paths past 260 characters must still work. No hook of the repository's and
        // no file watcher of its configuration runs, in this command or in the ones git starts for it
        .args(["-c", "core.longpaths=true", "-c", &hooks, "-c", "core.fsmonitor=false", "-C"])
        .arg(dir)
        .args(args)
        .spawn()
        .map_err(|e| format!("Couldn't run git ({e}). Is it installed and on the PATH?"))?;
    let pid = child.id();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(child.wait_with_output());
    });
    let output = match rx.recv_timeout(GIT_TIMEOUT) {
        Ok(output) => output.map_err(|e| format!("git failed: {e}"))?,
        Err(_) => {
            kill_tree(pid);
            return Err(format!("git {} took more than {} s and was stopped", args.first().unwrap_or(&""), GIT_TIMEOUT.as_secs()));
        }
    };
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if message.is_empty() { format!("git {} failed", args.first().unwrap_or(&"")) } else { message })
    }
}

fn git_error(message: String) -> AppError {
    AppError::new("git", message)
}

/// The repository path an origin URL points to on the connector's host, in lower case.
///
/// - https: the host (and port) must be the connector's, and a self-hosted GitLab's path prefix is taken off
///   (`https://git.acme.net/gitlab/team/app.git` → `team/app`).
/// - ssh (`git@host:team/app.git`, `ssh://git@host:2222/team/app`): the host must be the connector's (`ssh.github.com`
///   too, for github.com), or an alias from `~/.ssh/config` (`git@github-work:…`, a name without a dot), which can't be
///   checked; the path must still be the repository's.
///
/// None for anything else.
pub fn repo_of_remote(remote: &str, connector: &Connector) -> Option<String> {
    let remote = remote.trim();
    let web = Url::parse(&connector.web).ok()?;
    let path = if let Some(rest) = remote.strip_prefix("https://").or_else(|| remote.strip_prefix("http://")) {
        let (authority, path) = rest.split_once('/')?;
        let host_port = authority.rsplit('@').next()?.to_ascii_lowercase();
        let wanted = match web.port() {
            Some(port) => format!("{}:{port}", web.host_str()?),
            None => web.host_str()?.to_string(),
        };
        let www = format!("www.{wanted}");
        if host_port != wanted && host_port != www {
            return None;
        }
        let prefix = web.path().trim_matches('/');
        if prefix.is_empty() { path } else { path.strip_prefix(prefix)?.strip_prefix('/')? }
    } else if let Some(rest) = remote.strip_prefix("ssh://") {
        let (authority, path) = rest.split_once('/')?;
        let host = authority.rsplit('@').next()?.split(':').next()?;
        if !ssh_host_ok(host, connector) {
            return None;
        }
        path
    } else {
        // scp-like: [user@]host:group/name
        let (host, path) = remote.split_once(':')?;
        if host.contains('/') || host.contains('\\') || host.len() == 1 {
            // A Windows path (C:\…) or a local one
            return None;
        }
        if !ssh_host_ok(host.rsplit('@').next()?, connector) {
            return None;
        }
        path
    };
    let repo = path.trim_end_matches('/').trim_end_matches(".git");
    check_repo(connector.kind, repo).ok()?;
    Some(repo.to_ascii_lowercase())
}

/// An ssh remote's host for this connector: its own, GitHub's ssh-over-443 host for github.com, or an alias
fn ssh_host_ok(host: &str, connector: &Connector) -> bool {
    let host = host.to_ascii_lowercase();
    let own = connector.host();
    host == own || (own == "github.com" && host == "ssh.github.com") || !host.contains('.')
}

/// The top of the clone at `folder`, after checking that its `origin` is `repo` on the connector's host.
pub(crate) fn check_clone(folder: &Path, connector: &Connector, repo: &str) -> Result<PathBuf> {
    let top = git(folder, &["rev-parse", "--show-toplevel"]).map_err(|_| AppError::new("git", "This folder isn't a git repository"))?;
    let top = PathBuf::from(top);
    // As configured: `remote get-url` would apply `insteadOf` rewrites
    let origin = git(&top, &["config", "--get", "remote.origin.url"]).map_err(|_| AppError::new("git", "This clone has no remote called origin"))?;
    match repo_of_remote(&origin, connector) {
        Some(found) if found == repo.to_ascii_lowercase() => Ok(top),
        Some(found) => Err(AppError::new("git", format!("This clone's origin is {found}, not {repo}"))),
        None => Err(AppError::new("git", format!("This clone's origin ({origin}) isn't a repository on {}", connector.web))),
    }
}

/// A branch name git and Sprocket both accept, that can't be taken for an option or climb out of `refs/`.
pub(crate) fn check_branch(name: &str) -> Result<()> {
    let ok = !name.is_empty()
        && !name.starts_with(['-', '/', '.'])
        && !name.ends_with(['/', '.'])
        && !name.contains("..")
        && !name.contains("//")
        && !name.ends_with(".lock")
        && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c));
    if ok { Ok(()) } else { Err(AppError::invalid("This branch has a name the app can't use")) }
}

fn check_base_ref(base: &str) -> Result<()> {
    check_branch(base).map_err(|_| AppError::invalid("The pull request's base branch has a name the app can't use"))
}

pub(crate) fn check_sha(sha: &str) -> Result<()> {
    if sha.len() == 40 && sha.chars().all(|c| c.is_ascii_hexdigit()) { Ok(()) } else { Err(AppError::invalid("Invalid head commit")) }
}

/// Where the pull request's checkout goes in a clone
pub fn checkout_path(clone: &Path, number: u64) -> PathBuf {
    clone.join(".claude").join("worktrees").join(format!("pr-{number}"))
}

fn same_place(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

/// Whether `path` is one of the clone's worktrees, and git works in it there:
/// - registered with the clone;
/// - the folder itself under the clone's `.claude/worktrees`, not a link to another place (the clone, say);
/// - where git finds its work tree. With its `.git` file gone, git would climb to the clone and act on that: a reset
///   meant for the checkout would then undo your own work.
pub(crate) fn is_worktree_of(clone: &Path, path: &Path) -> bool {
    let registered = git(clone, &["worktree", "list", "--porcelain"]).is_ok_and(|listing| {
        listing.lines().filter_map(|l| l.strip_prefix("worktree ")).any(|p| same_place(Path::new(p), path))
    });
    let in_place = || match (std::fs::canonicalize(path), std::fs::canonicalize(clone), path.file_name()) {
        (Ok(real), Ok(real_clone), Some(name)) => real == real_clone.join(".claude").join("worktrees").join(name),
        _ => false,
    };
    let own = || path.join(".git").is_file() && git(path, &["rev-parse", "--show-toplevel"]).is_ok_and(|top| same_place(Path::new(&top), path));
    registered && in_place() && own()
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Checkout {
    pub folder: String,
    /// The commit it is at
    pub head_sha: String,
    /// It is at an older commit than the pull request's, left there because an agent works in it
    pub stale: bool,
}

pub(crate) fn prepare(clone: &Path, connector: &Connector, repo: &str, number: u64, head_sha: &str, base_ref: &str, busy: bool) -> Result<Checkout> {
    let _one_at_a_time = GIT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let clone = check_clone(clone, connector, repo)?;
    let pr_ref = format!("+{}:refs/remotes/origin/pr/{number}", connector.head_ref(number));
    let base = format!("+refs/heads/{base_ref}:refs/remotes/origin/{base_ref}");
    git(&clone, &["fetch", "--no-tags", "origin", &pr_ref, &base]).map_err(|e| git_error(format!("Couldn't fetch the pull request: {e}")))?;
    let commit = format!("{head_sha}^{{commit}}");
    if git(&clone, &["cat-file", "-e", &commit]).is_err() {
        return Err(AppError::new("moved", "The pull request has new commits: refresh it"));
    }

    let path = checkout_path(&clone, number);
    let folder = path.to_string_lossy().to_string();
    if !path.exists() {
        // A checkout deleted by hand stays registered until pruned
        let _ = git(&clone, &["worktree", "prune"]);
        let target = path.to_string_lossy();
        git(&clone, &["worktree", "add", "--detach", &target, head_sha]).map_err(|e| git_error(format!("Couldn't make the checkout: {e}")))?;
        return Ok(Checkout { folder, head_sha: head_sha.to_string(), stale: false });
    }
    if !is_worktree_of(&clone, &path) {
        return Err(AppError::new("git", format!("{folder} exists but isn't a worktree of this clone: move it away first")));
    }
    let at = git(&path, &["rev-parse", "HEAD"]).map_err(git_error)?;
    if busy {
        // An agent works in it: it stays as it is, wherever it is
        let stale = !at.eq_ignore_ascii_case(head_sha);
        return Ok(Checkout { folder, head_sha: at, stale });
    }
    // About to be read as the pull request's code (a review, a fix): it must be that code and nothing more, even
    // when it is already at the head
    let status = git(&path, &["status", "--porcelain", "--untracked-files=all"]).map_err(git_error)?;
    if !status.is_empty() {
        return Err(AppError::new("git", format!("The checkout at {folder} has changes git doesn't know about: it was left as it is")));
    }
    if at.eq_ignore_ascii_case(head_sha) {
        return Ok(Checkout { folder, head_sha: at, stale: false });
    }
    git(&path, &["checkout", "--detach", "--quiet", head_sha]).map_err(|e| git_error(format!("Couldn't move the checkout: {e}")))?;
    Ok(Checkout { folder, head_sha: head_sha.to_string(), stale: false })
}

pub(crate) async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| AppError::new("git", e.to_string()))?
}

/// Makes the pull request's checkout, or moves it to the head commit. `busy`: an agent works in it, so it stays where
/// it is. The folder is worked out here from the repository's linked clone, never taken from the interface.
pub async fn checkout_for(db: &Db, connector: &Connector, repo: &str, number: u64, head_sha: &str, base_ref: &str, busy: bool) -> Result<Checkout> {
    check_pr(connector.kind, repo, number)?;
    check_sha(head_sha)?;
    check_base_ref(base_ref)?;
    let clone = db
        .clone_of(&connector.id, repo)?
        .ok_or_else(|| AppError::new("noClone", format!("Link {repo} to a local clone in Settings › Repositories first")))?;
    let (connector, repo, head_sha, base_ref) = (connector.clone(), repo.to_string(), head_sha.to_string(), base_ref.to_string());
    blocking(move || prepare(Path::new(&clone), &connector, &repo, number, &head_sha, &base_ref, busy)).await
}

#[tauri::command]
pub fn repos_list(db: tauri::State<'_, Db>) -> Result<Vec<RepoFolder>> {
    db.repos()
}

/// Links a repository to its clone on this computer, once git says the clone's origin is that repository.
#[tauri::command]
pub async fn repo_link(db: tauri::State<'_, Db>, connector: String, repo: String, folder: String) -> Result<RepoFolder> {
    let connector = db.connector(&connector)?.ok_or_else(|| AppError::new("notFound", "This connector was removed"))?;
    let web_prefix = format!("{}/", connector.web);
    let repo = repo.trim().trim_start_matches(web_prefix.as_str()).trim_end_matches('/').trim_end_matches(".git").to_string();
    check_repo(connector.kind, &repo)?;
    let (c, repo_for_git) = (connector.clone(), repo.clone());
    let top = blocking(move || check_clone(Path::new(&folder), &c, &repo_for_git)).await?;
    let folder = top.to_string_lossy().replace('/', "\\");
    db.set_repo(&connector.id, &repo, &folder)?;
    Ok(RepoFolder { connector: connector.id, repo, folder })
}

#[tauri::command]
pub fn repo_unlink(db: tauri::State<'_, Db>, connector: String, repo: String) -> Result<()> {
    db.remove_repo(&connector, &repo)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::forge::Kind;

    fn github() -> Connector {
        Connector { id: "c1".into(), kind: Kind::Github, name: "GitHub".into(), web: "https://github.com".into(), login: "luc".into() }
    }

    #[test]
    fn reads_origins_on_a_self_hosted_gitlab() {
        let lab = Connector { id: "c2".into(), kind: Kind::Gitlab, name: "Work".into(), web: "https://git.acme.net:8443/gitlab".into(), login: "luc".into() };
        for url in [
            "https://git.acme.net:8443/gitlab/Team/Infra/charts.git",
            "git@git.acme.net:team/infra/charts.git",
            "ssh://git@git.acme.net:2222/team/infra/charts.git",
        ] {
            assert_eq!(repo_of_remote(url, &lab).as_deref(), Some("team/infra/charts"), "{url}");
        }
        for url in [
            "https://git.acme.net/gitlab/team/charts.git",
            "https://gitlab.com/team/infra/charts.git",
            "https://git.acme.net:8443/team/charts",
            "git@gitlab.com:team/infra/charts.git",
        ] {
            assert_eq!(repo_of_remote(url, &lab), None, "{url}");
        }
    }

    #[test]
    fn reads_github_origins_in_their_usual_forms() {
        for url in [
            "https://github.com/Acme/Shop.git",
            "https://github.com/acme/shop",
            "https://luc@github.com/acme/shop/",
            "git@github.com:acme/shop.git",
            "ssh://git@github.com/acme/shop.git",
            "ssh://git@ssh.github.com:443/acme/shop.git",
            "git@github-work:acme/shop.git",
        ] {
            assert_eq!(repo_of_remote(url, &github()).as_deref(), Some("acme/shop"), "{url}");
        }
        for url in ["https://gitlab.com/acme/shop.git", "https://github.com/acme", "C:/src/shop", "C:\\src\\shop", "file:///c/x", "git@host:a/b/c"] {
            assert_eq!(repo_of_remote(url, &github()), None, "{url}");
        }
    }

    #[test]
    fn looks_for_hooks_only_in_an_empty_folder() {
        let dir = std::env::temp_dir().join(format!("prr-no-hooks-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(empty_dir(&dir).is_ok());
        std::fs::write(dir.join("pre-push"), "x").unwrap();
        assert!(empty_dir(&dir).unwrap_err().contains("should be empty"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn takes_only_plain_branch_names_and_full_commits() {
        for ok in ["main", "release/2.1", "feat_x-y.z"] {
            assert!(check_base_ref(ok).is_ok(), "{ok}");
        }
        for bad in ["", "-x", "--upload-pack=evil", "a..b", "/main", "main/", "a b", "main.lock", "a:b", "refs//x"] {
            assert!(check_base_ref(bad).is_err(), "{bad}");
        }
        assert!(check_sha(&"0".repeat(40)).is_ok());
        assert!(check_sha("HEAD").is_err());
        assert!(check_sha(&format!("-{}", "0".repeat(39))).is_err());
    }

    /// A real clone with a pull request ref, made in a temporary folder: the checkout is made, moved, and left alone
    /// when it has changes or an agent works in it.
    #[test]
    fn makes_and_moves_a_checkout() {
        let root = std::env::temp_dir().join(format!("prr-checkout-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let origin = root.join("origin");
        let clone = root.join("clone");
        std::fs::create_dir_all(&origin).unwrap();
        let run = |dir: &Path, args: &[&str]| git(dir, args).unwrap();
        run(&origin, &["init", "--quiet", "--initial-branch=main"]);
        run(&origin, &["config", "user.email", "t@example.com"]);
        run(&origin, &["config", "user.name", "T"]);
        std::fs::write(origin.join("a.txt"), "one\n").unwrap();
        run(&origin, &["add", "."]);
        run(&origin, &["commit", "--quiet", "-m", "one"]);
        run(&origin, &["checkout", "--quiet", "-b", "feature"]);
        std::fs::write(origin.join("a.txt"), "two\n").unwrap();
        run(&origin, &["commit", "--quiet", "-am", "two"]);
        let first = run(&origin, &["rev-parse", "HEAD"]);
        run(&origin, &["update-ref", "refs/pull/7/head", &first]);
        run(&root, &["clone", "--quiet", &origin.to_string_lossy(), &clone.to_string_lossy()]);

        // A folder origin isn't GitHub: refused
        assert!(prepare(&clone, &github(), "acme/shop", 7, &first, "main", false).is_err());

        // GitHub's URL as origin, which git rewrites to the folder when it fetches
        let real = origin.to_string_lossy().replace('\\', "/");
        run(&clone, &["remote", "set-url", "origin", "https://github.com/acme/shop.git"]);
        run(&clone, &["config", &format!("url.{real}.insteadOf"), "https://github.com/acme/shop.git"]);
        let made = prepare(&clone, &github(), "acme/shop", 7, &first, "main", false).unwrap();
        assert!(!made.stale);
        let path = PathBuf::from(&made.folder);
        assert_eq!(std::fs::read_to_string(path.join("a.txt")).unwrap().trim(), "two");
        assert!(run(&clone, &["rev-parse", "origin/main"]).len() == 40);

        // New commits on the pull request: moved, unless busy or changed
        std::fs::write(origin.join("a.txt"), "three\n").unwrap();
        run(&origin, &["commit", "--quiet", "-am", "three"]);
        let second = run(&origin, &["rev-parse", "HEAD"]);
        run(&origin, &["update-ref", "refs/pull/7/head", &second]);
        let busy = prepare(&clone, &github(), "acme/shop", 7, &second, "main", true).unwrap();
        assert!(busy.stale);
        assert_eq!(busy.head_sha, first);
        std::fs::write(path.join("notes.txt"), "mine").unwrap();
        assert!(prepare(&clone, &github(), "acme/shop", 7, &second, "main", false).unwrap_err().message.contains("changes"));
        std::fs::remove_file(path.join("notes.txt")).unwrap();
        let moved = prepare(&clone, &github(), "acme/shop", 7, &second, "main", false).unwrap();
        assert_eq!(moved.head_sha, second);
        assert_eq!(std::fs::read_to_string(path.join("a.txt")).unwrap().trim(), "three");

        // At the head already, but with something of its own: not to be read as the pull request's code
        std::fs::write(path.join("notes.txt"), "mine").unwrap();
        assert!(prepare(&clone, &github(), "acme/shop", 7, &second, "main", false).unwrap_err().message.contains("changes"));
        assert!(!prepare(&clone, &github(), "acme/shop", 7, &second, "main", true).unwrap().stale);
        std::fs::remove_file(path.join("notes.txt")).unwrap();

        // A head the pull request no longer has
        assert_eq!(prepare(&clone, &github(), "acme/shop", 7, &"0".repeat(40), "main", false).unwrap_err().kind, "moved");
        let _ = std::fs::remove_dir_all(&root);
    }
}
