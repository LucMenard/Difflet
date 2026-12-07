//! LeafDiff was called Difflet up to v0.2.0, with its own data folder and its own entries in Credential Manager. The
//! first time LeafDiff starts, what Difflet kept comes along: its database, then the tokens of its connectors and of
//! Sprocket. Difflet's own copies are left as they are, so the old app works until it is removed.

use std::path::{Path, PathBuf};

use keyring::Entry;
use rusqlite::{Connection, OpenFlags};

use crate::db::Db;
use crate::{forge, sprocket};

const OLD_SERVICE: &str = "com.difflet.app";
const OLD_DB: &str = "difflet.db";

/// Difflet's data folder, next to LeafDiff's: the same name with `difflet` for `leafdiff` (`com.difflet.app`, and
/// `com.difflet.app.dev` for the development build). None when `dir` isn't LeafDiff's.
fn old_dir(dir: &Path) -> Option<PathBuf> {
    let name = dir.file_name()?.to_str()?;
    let old = name.replace("leafdiff", "difflet");
    (old != name).then(|| dir.with_file_name(old))
}

/// Copies Difflet's database to `new` when LeafDiff has none yet and Difflet left one. True when it did.
fn copy_database(old: &Path, new: &Path) -> Result<bool, String> {
    if new.exists() || !old.exists() {
        return Ok(false);
    }
    let part = new.with_extension("db.part");
    let _ = std::fs::remove_file(&part);
    let target = part.to_str().ok_or("the data folder's path isn't UTF-8")?;
    // Through SQLite rather than a file copy: an installed Difflet may be writing to its database right now
    let conn = Connection::open_with_flags(old, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
    conn.execute("VACUUM INTO ?1", [target]).map_err(|e| e.to_string())?;
    drop(conn);
    std::fs::rename(&part, new).map_err(|e| e.to_string())?;
    Ok(true)
}

/// On LeafDiff's first start in `dir`, copies Difflet's database to `path`. True when it did. A failure is logged and
/// LeafDiff starts empty, as it does without Difflet.
pub fn database(dir: &Path, path: &Path) -> bool {
    let Some(old) = old_dir(dir) else {
        return false;
    };
    match copy_database(&old.join(OLD_DB), path) {
        Ok(copied) => copied,
        Err(e) => {
            log::warn!("Difflet's database wasn't carried over: {e}");
            false
        }
    }
}

/// Copies one of Difflet's entries in Credential Manager to LeafDiff's, unless LeafDiff has it. True when it did.
fn copy_token(user: &str) -> bool {
    let (Ok(old), Ok(new)) = (Entry::new(OLD_SERVICE, user), Entry::new(forge::KEYRING_SERVICE, user)) else {
        return false;
    };
    if new.get_password().is_ok() {
        return false;
    }
    old.get_password().is_ok_and(|token| new.set_password(&token).is_ok())
}

/// Once the database has come along: the tokens of its connectors, and Sprocket's. Only then, so that a token removed
/// in LeafDiff later doesn't come back from Difflet's.
pub fn tokens(db: &Db) {
    let connectors = db.connectors().unwrap_or_default();
    let users = connectors.iter().map(|c| forge::keychain_user(&c.id)).chain([sprocket::KEYRING_USER.to_string()]);
    let copied = users.filter(|user| copy_token(user)).count();
    log::info!("Carried over from Difflet: its database, and {copied} of {} tokens", connectors.len() + 1);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::forge::{Connector, Kind};

    #[test]
    fn finds_difflets_folder_next_to_leafdiffs() {
        assert_eq!(old_dir(Path::new("C:/data/com.leafdiff.app")), Some(PathBuf::from("C:/data/com.difflet.app")));
        assert_eq!(old_dir(Path::new("C:/data/com.leafdiff.app.dev")), Some(PathBuf::from("C:/data/com.difflet.app.dev")));
        assert_eq!(old_dir(Path::new("C:/data/com.other.app")), None);
    }

    #[test]
    fn copies_difflets_database_once_and_leaves_it_in_place() {
        let root = std::env::temp_dir().join(format!("leafdiff-carry-over-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let (old, new) = (root.join("difflet.db"), root.join("leafdiff.db"));

        assert!(!copy_database(&old, &new).unwrap(), "nothing to copy without Difflet");
        assert!(!new.exists());

        let connector = Connector { id: "c1".into(), kind: Kind::Github, name: "GitHub".into(), web: "https://github.com".into(), login: "luc".into() };
        Db::open(&old).unwrap().add_connector(&connector).unwrap();
        assert!(copy_database(&old, &new).unwrap());
        // The copy opens as a database of today's version, with what Difflet kept
        assert_eq!(Db::open(&new).unwrap().connectors().unwrap(), vec![connector.clone()]);
        assert_eq!(Db::open(&old).unwrap().connectors().unwrap(), vec![connector]);
        assert!(!root.join("leafdiff.db.part").exists());

        // LeafDiff's own database is never replaced
        Db::open(&new).unwrap().remove_connector("c1").unwrap();
        assert!(!copy_database(&old, &new).unwrap());
        assert!(Db::open(&new).unwrap().connectors().unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&root);
    }
}
