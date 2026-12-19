use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, ErrorKind},
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const HISTORY_LIMIT: u32 = 50;
pub(super) type Fingerprint = [u8; 48];

#[cfg(windows)]
mod file_identity;

#[cfg(windows)]
pub(super) fn fingerprint(path: &Path) -> Option<Fingerprint> {
    let file = file_identity::open(path.to_str()?, false).ok()?;
    file_identity::fingerprint(&file).ok()
}

#[cfg(windows)]
pub(super) fn open_verified(path: &Path, expected: &Fingerprint) -> Result<fs::File, &'static str> {
    let file = file_identity::open_for_read(path).map_err(|_| "recoverySourceUnavailable")?;
    let actual = file_identity::fingerprint(&file).map_err(|_| "recoverySourceUnavailable")?;
    if &actual != expected {
        return Err("recoverySourceUnavailable");
    }
    Ok(file)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Entry {
    pub(super) id: i64,
    path: String,
    saved_at_ms: i64,
    duration_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    operation_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Chapter {
    pub(super) position_ms: u64,
    pub(super) title: String,
}

struct History(Connection);

impl History {
    fn open(directory: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        fs::create_dir_all(directory)?;
        let db = Connection::open(directory.join("screen-recording-history.sqlite3"))?;
        db.busy_timeout(Duration::from_secs(2))?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS recordings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                path TEXT NOT NULL UNIQUE,
                saved_at_ms INTEGER NOT NULL,
                duration_ms INTEGER NOT NULL
             );",
        )?;
        db.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE IF NOT EXISTS recording_markers (
                recording_id INTEGER NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
                position_ms INTEGER NOT NULL,
                PRIMARY KEY (recording_id, position_ms)
             );
             CREATE TABLE IF NOT EXISTS recording_marker_titles (
                recording_id INTEGER NOT NULL,
                position_ms INTEGER NOT NULL,
                title TEXT NOT NULL,
                PRIMARY KEY (recording_id, position_ms),
                FOREIGN KEY (recording_id, position_ms)
                    REFERENCES recording_markers(recording_id, position_ms) ON DELETE CASCADE
             );
             CREATE TABLE IF NOT EXISTS recording_cursor_trails (
                recording_id INTEGER PRIMARY KEY REFERENCES recordings(id) ON DELETE CASCADE,
                samples BLOB NOT NULL
             );
             CREATE TABLE IF NOT EXISTS recording_operations (
                recording_id INTEGER PRIMARY KEY REFERENCES recordings(id) ON DELETE CASCADE,
                operation_id TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS recording_file_identities (
                recording_id INTEGER PRIMARY KEY REFERENCES recordings(id) ON DELETE CASCADE,
                fingerprint BLOB NOT NULL
             );",
        )?;
        Ok(Self(db))
    }

    #[cfg(test)]
    fn record(&mut self, path: &str, saved_at_ms: i64, duration_ms: u64) -> rusqlite::Result<()> {
        self.record_marked(path, saved_at_ms, duration_ms, &[])
    }

    #[cfg(test)]
    fn record_marked(
        &mut self,
        path: &str,
        saved_at_ms: i64,
        duration_ms: u64,
        markers: &[u64],
    ) -> rusqlite::Result<()> {
        self.record_chapters(path, saved_at_ms, duration_ms, markers, &[], None)
    }

    fn record_chapters(
        &mut self,
        path: &str,
        saved_at_ms: i64,
        duration_ms: u64,
        markers: &[u64],
        chapters: &[Chapter],
        operation_id: Option<&str>,
    ) -> rusqlite::Result<()> {
        #[cfg(windows)]
        let fingerprint = fingerprint(Path::new(path));
        #[cfg(not(windows))]
        let fingerprint = None;
        self.record_with_fingerprint(
            path,
            saved_at_ms,
            duration_ms,
            markers,
            chapters,
            operation_id,
            fingerprint,
            &[],
        )
    }

    fn record_with_fingerprint(
        &mut self,
        path: &str,
        saved_at_ms: i64,
        duration_ms: u64,
        markers: &[u64],
        chapters: &[Chapter],
        operation_id: Option<&str>,
        fingerprint: Option<Fingerprint>,
        cursor: &[[u32; 3]],
    ) -> rusqlite::Result<()> {
        let transaction = self.0.transaction()?;
        transaction.execute(
            "INSERT OR REPLACE INTO recordings (path, saved_at_ms, duration_ms)
             VALUES (?1, ?2, ?3)",
            params![path, saved_at_ms, duration_ms],
        )?;
        let id = transaction.last_insert_rowid();
        if let Some(fingerprint) = fingerprint {
            if !cursor.is_empty() {
                let mut bytes = Vec::with_capacity(cursor.len() * 8);
                for &[ms, x, y] in cursor {
                    bytes.extend_from_slice(&ms.to_le_bytes());
                    bytes.extend_from_slice(&(x as u16).to_le_bytes());
                    bytes.extend_from_slice(&(y as u16).to_le_bytes());
                }
                transaction.execute(
                    "INSERT INTO recording_cursor_trails (recording_id, samples) VALUES (?1, ?2)",
                    params![id, bytes],
                )?;
            }
            transaction.execute(
                "INSERT INTO recording_file_identities (recording_id, fingerprint) VALUES (?1, ?2)",
                params![id, &fingerprint[..]],
            )?;
        }
        if let Some(operation_id) = operation_id.filter(|id| super::trace::valid(id)) {
            transaction.execute(
                "INSERT INTO recording_operations (recording_id, operation_id) VALUES (?1, ?2)",
                params![id, operation_id],
            )?;
        }
        {
            let mut insert = transaction.prepare(
                "INSERT OR IGNORE INTO recording_markers (recording_id, position_ms) VALUES (?1, ?2)",
            )?;
            for position in markers.iter().filter(|&&position| position < duration_ms) {
                insert.execute(params![id, position])?;
            }
        }
        Self::insert_titles(&transaction, id, chapters)?;
        transaction.execute(
            "DELETE FROM recordings WHERE id IN (
                SELECT id FROM recordings ORDER BY id DESC LIMIT -1 OFFSET ?1
            )",
            [HISTORY_LIMIT],
        )?;
        transaction.commit()
    }

    fn insert_titles(db: &Connection, id: i64, chapters: &[Chapter]) -> rusqlite::Result<()> {
        let mut insert = db.prepare(
            "INSERT OR REPLACE INTO recording_marker_titles (recording_id, position_ms, title)
             SELECT recording_id, position_ms, ?3 FROM recording_markers
             WHERE recording_id = ?1 AND position_ms = ?2",
        )?;
        for chapter in chapters {
            insert.execute(params![id, chapter.position_ms, chapter.title])?;
        }
        Ok(())
    }

    #[cfg(windows)]
    fn titles(&self, id: i64) -> rusqlite::Result<Vec<Chapter>> {
        let mut query = self.0.prepare(
            "SELECT position_ms, title FROM recording_marker_titles
             WHERE recording_id = ?1 ORDER BY position_ms",
        )?;
        let rows = query.query_map([id], |row| {
            Ok(Chapter {
                position_ms: row.get(0)?,
                title: row.get(1)?,
            })
        })?;
        rows.collect()
    }

    fn list(&self) -> rusqlite::Result<Vec<Entry>> {
        let mut query = self.0.prepare(
            "SELECT r.id, r.path, r.saved_at_ms, r.duration_ms, o.operation_id
             FROM recordings r LEFT JOIN recording_operations o ON o.recording_id = r.id
             ORDER BY r.id DESC LIMIT ?1",
        )?;
        let rows = query.query_map([HISTORY_LIMIT], |row| {
            Ok(Entry {
                id: row.get(0)?,
                path: row.get(1)?,
                saved_at_ms: row.get(2)?,
                duration_ms: row.get(3)?,
                operation_id: row
                    .get::<_, Option<String>>(4)?
                    .filter(|id| super::trace::valid(id)),
            })
        })?;
        rows.collect()
    }

    fn path(&self, id: i64) -> rusqlite::Result<Option<String>> {
        self.0
            .query_row("SELECT path FROM recordings WHERE id = ?1", [id], |row| {
                row.get(0)
            })
            .optional()
    }

    #[cfg(windows)]
    fn verified_file(&self, id: i64) -> Result<VerifiedFile, &'static str> {
        let (path, stored): (String, Option<Vec<u8>>) = self
            .0
            .query_row(
                "SELECT r.path, f.fingerprint FROM recordings r
                 LEFT JOIN recording_file_identities f ON f.recording_id = r.id WHERE r.id = ?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(report)?
            .ok_or("historyFileUnavailable")?;
        let resolved = file(&path)?;
        let guard = if let Some(stored) = stored {
            let guard =
                file_identity::open_for_read(&resolved).map_err(|_| "historyFileUnavailable")?;
            let actual =
                file_identity::fingerprint(&guard).map_err(|_| "historyIdentityMismatch")?;
            if actual.as_slice() != stored.as_slice() {
                return Err("historyIdentityMismatch");
            }
            Some(guard)
        } else {
            None
        };
        Ok(VerifiedFile {
            path: resolved,
            _guard: guard,
        })
    }

    #[cfg(windows)]
    fn detail(&self, id: i64) -> Result<(VerifiedFile, Vec<u64>), &'static str> {
        let input = self.verified_file(id)?;
        let mut statement = self.0.prepare(
            "SELECT position_ms FROM recording_markers WHERE recording_id = ?1 ORDER BY position_ms",
        ).map_err(report)?;
        let markers = statement
            .query_map([id], |row| row.get(0))
            .map_err(report)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(report)?;
        Ok((input, markers))
    }

    fn remove(&self, id: i64) -> rusqlite::Result<()> {
        self.0
            .execute("DELETE FROM recordings WHERE id = ?1", [id])?;
        Ok(())
    }

    #[cfg(windows)]
    fn delete(&mut self, id: i64) -> Result<(String, bool), &'static str> {
        let transaction = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(report)?;
        let (path, fingerprint): (String, Option<Vec<u8>>) = transaction
            .query_row(
                "SELECT r.path, f.fingerprint FROM recordings r
                 LEFT JOIN recording_file_identities f ON f.recording_id = r.id WHERE r.id = ?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(report)?
            .ok_or("historyFileUnavailable")?;
        let file = match file_identity::open(&path, fingerprint.is_some()) {
            Ok(file) => Some(file),
            Err(error) if error.kind() == ErrorKind::NotFound => None,
            Err(error) => return Err(report_delete(error)),
        };
        if let Some(file) = &file {
            let actual = file_identity::fingerprint(file).map_err(report_delete)?;
            if fingerprint.as_deref() != Some(&actual[..]) {
                return Err("historyIdentityMismatch");
            }
        }
        transaction
            .execute("DELETE FROM recordings WHERE id = ?1", [id])
            .map_err(report)?;
        let deleted = file.is_some();
        if let Some(file) = file {
            file_identity::delete(file).map_err(report_delete)?;
        }
        transaction.commit().map_err(report)?;
        Ok((path, deleted))
    }

    #[cfg(not(windows))]
    fn delete(&mut self, _id: i64) -> Result<(String, bool), &'static str> {
        Err("historyIdentityMismatch")
    }
}

fn report(error: impl std::fmt::Display) -> &'static str {
    super::diagnostics::warn("TK-REC-007", "history-storage", error);
    "historyUnavailable"
}

fn current_history() -> Result<History, &'static str> {
    let directory = crate::native_runtime::toolknit_app_data_dir().map_err(report)?;
    History::open(&directory).map_err(report)
}

#[cfg(windows)]
pub(super) fn record_published(
    path: &str,
    duration_ms: u64,
    markers: &[u64],
    fingerprint: Option<Fingerprint>,
) -> Result<(), &'static str> {
    record_with_cursor(path, duration_ms, markers, fingerprint, &[])
}

#[cfg(windows)]
pub(super) fn cursor_trail(id: Option<i64>) -> Result<Vec<[u32; 3]>, &'static str> {
    let Some(id) = id else {
        return Ok(Vec::new());
    };
    let bytes: Option<Vec<u8>> = current_history()?.0.query_row(
        "SELECT samples FROM recording_cursor_trails WHERE recording_id = ?1 AND length(samples) <= 1600000",
        [id], |row| row.get(0)
    ).optional().map_err(report)?;
    let Some(bytes) = bytes else {
        return Ok(Vec::new());
    };
    let mut points = Vec::with_capacity(bytes.len() / 8);
    for b in bytes.chunks_exact(8) {
        let ms = u32::from_le_bytes([b[0], b[1], b[2], b[3]]);
        let x = u16::from_le_bytes([b[4], b[5]]) as u32;
        let y = u16::from_le_bytes([b[6], b[7]]) as u32;
        if x > 10000 || y > 10000 || points.last().is_some_and(|p: &[u32; 3]| p[0] >= ms) {
            return Ok(Vec::new());
        }
        points.push([ms, x, y]);
    }
    Ok(points)
}

#[cfg(windows)]
pub(super) fn record_with_cursor(
    path: &str,
    duration_ms: u64,
    markers: &[u64],
    fingerprint: Option<Fingerprint>,
    cursor: &[[u32; 3]],
) -> Result<(), &'static str> {
    let saved_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_millis() as i64);
    let operation_id = super::trace::current();
    current_history()?
        .record_with_fingerprint(
            path,
            saved_at_ms,
            duration_ms,
            markers,
            &[],
            operation_id.as_deref(),
            fingerprint,
            cursor,
        )
        .map_err(report)
}

pub(super) fn record_chapters(
    path: &str,
    duration_ms: u64,
    markers: &[u64],
    chapters: &[Chapter],
) -> Result<(), &'static str> {
    store(path, duration_ms, markers, chapters, None)
}

fn store(
    path: &str,
    duration_ms: u64,
    markers: &[u64],
    chapters: &[Chapter],
    operation_id: Option<&str>,
) -> Result<(), &'static str> {
    let saved_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_millis() as i64);
    current_history()?
        .record_chapters(
            path,
            saved_at_ms,
            duration_ms,
            markers,
            chapters,
            operation_id,
        )
        .map_err(report)
}

#[cfg(windows)]
pub(super) fn id_for_path(path: &str) -> Result<Option<i64>, &'static str> {
    current_history()?
        .0
        .query_row("SELECT id FROM recordings WHERE path = ?1", [path], |row| {
            row.get(0)
        })
        .optional()
        .map_err(report)
}

#[cfg(windows)]
pub(super) fn titles(id: Option<i64>) -> Result<Vec<Chapter>, &'static str> {
    id.map_or_else(
        || Ok(Vec::new()),
        |id| current_history()?.titles(id).map_err(report),
    )
}

#[cfg(windows)]
pub(super) fn save_titles(id: i64, chapters: &[Chapter]) -> Result<(), &'static str> {
    let mut history = current_history()?;
    let transaction = history.0.transaction().map_err(report)?;
    transaction
        .execute(
            "DELETE FROM recording_marker_titles WHERE recording_id = ?1",
            [id],
        )
        .map_err(report)?;
    History::insert_titles(&transaction, id, chapters).map_err(report)?;
    transaction.commit().map_err(report)
}

pub(super) fn list() -> Result<Vec<Entry>, &'static str> {
    current_history()?.list().map_err(report)
}

pub(super) fn remove(id: i64) -> Result<(), &'static str> {
    current_history()?.remove(id).map_err(report)
}

pub(super) fn delete(id: i64) -> Result<(String, bool), &'static str> {
    current_history()?.delete(id)
}

#[cfg(windows)]
fn report_delete(error: io::Error) -> &'static str {
    log::warn!(
        "error_id=TK-REC-007 stage=history-delete io_kind={:?} os_code={:?}",
        error.kind(),
        error.raw_os_error()
    );
    "historyDeleteFailed"
}

pub(super) fn file(path: &str) -> Result<PathBuf, &'static str> {
    checked_file(path).map_err(|_| "historyFileUnavailable")
}

fn checked_file(path: &str) -> io::Result<PathBuf> {
    let path = Path::new(path);
    if !path.is_absolute() || !super::format::Container::known_path(path) {
        return Err(io::Error::new(
            ErrorKind::InvalidInput,
            "Invalid recording path",
        ));
    }
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(io::Error::new(
            ErrorKind::InvalidInput,
            "Expected a regular recording file",
        ));
    }
    let resolved = path.canonicalize()?;
    if !super::format::Container::known_path(&resolved) {
        return Err(io::Error::new(
            ErrorKind::InvalidInput,
            "Invalid resolved recording path",
        ));
    }
    Ok(resolved)
}

#[cfg(windows)]
#[derive(Debug)]
pub(super) struct VerifiedFile {
    pub(super) path: PathBuf,
    _guard: Option<fs::File>,
}

#[cfg(windows)]
impl VerifiedFile {
    pub(super) fn external(path: &str) -> Result<Self, &'static str> {
        Ok(Self {
            path: file(path)?,
            _guard: None,
        })
    }
}

#[cfg(windows)]
pub(super) fn detail(id: i64) -> Result<(VerifiedFile, Vec<u64>), &'static str> {
    current_history()?.detail(id)
}

#[cfg(windows)]
pub(super) fn verify_path(path: &str, id: Option<i64>) -> Result<VerifiedFile, &'static str> {
    match id {
        Some(id) => current_history()?.verified_file(id),
        None => VerifiedFile::external(path),
    }
}

pub(super) fn open(id: i64, reveal: bool) -> Result<(), &'static str> {
    #[cfg(windows)]
    if !reveal {
        let input = current_history()?.verified_file(id)?;
        return opener::open(&input.path).map_err(|_| "playFailed");
    }
    let stored = current_history()?
        .path(id)
        .map_err(report)?
        .ok_or("historyFileUnavailable")?;
    let verified = file(&stored)?;
    if reveal {
        crate::platform::file_location::reveal_file(&verified).map_err(|_| "historyRevealFailed")
    } else {
        opener::open(stored).map_err(|_| "playFailed")
    }
}

#[cfg(test)]
mod tests {
    use super::{file, Chapter, History, HISTORY_LIMIT};

    #[cfg(windows)]
    #[test]
    fn permanent_delete_removes_only_the_selected_file_and_its_history() {
        let root =
            crate::test_temp_dir().join(format!("recording-history-delete-{}", std::process::id()));
        let mut history = History::open(&root).unwrap();
        let target = root.join("recording.mp4");
        let other = root.join("other.mp4");
        let invalid = root.join("directory.mp4");
        let target_path = target.to_str().unwrap();
        std::fs::write(&target, b"source").unwrap();
        std::fs::write(&other, b"other source").unwrap();
        std::fs::create_dir(&invalid).unwrap();
        history.record(other.to_str().unwrap(), 1, 2000).unwrap();
        history.record(invalid.to_str().unwrap(), 2, 2000).unwrap();
        history
            .record_marked(target_path, 3, 2000, &[1000])
            .unwrap();
        let entries = history.list().unwrap();
        let target_id = entries[0].id;
        let invalid_id = entries[1].id;
        assert_eq!(history.delete(invalid_id), Err("historyDeleteFailed"));
        assert!(invalid.is_dir());
        assert!(history.path(invalid_id).unwrap().is_some());

        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let locked = std::fs::OpenOptions::new()
                .read(true)
                .share_mode(0)
                .open(&target)
                .unwrap();
            assert_eq!(history.delete(target_id), Err("historyDeleteFailed"));
            assert!(history.path(target_id).unwrap().is_some());
            drop(locked);
        }
        assert_eq!(
            history.delete(target_id).unwrap(),
            (target_path.into(), true)
        );
        assert!(!target.exists());
        assert!(history.path(target_id).unwrap().is_none());
        let markers: i64 = history
            .0
            .query_row(
                "SELECT COUNT(*) FROM recording_markers WHERE recording_id = ?1",
                [target_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(markers, 0);
        assert_eq!(std::fs::read(&other).unwrap(), b"other source");
        assert!(history.path(entries[2].id).unwrap().is_some());

        history.record(target_path, 4, 2000).unwrap();
        let missing_id = history.list().unwrap()[0].id;
        assert_eq!(
            history.delete(missing_id).unwrap(),
            (target_path.into(), false)
        );
        assert!(history.path(missing_id).unwrap().is_none());
        drop(history);
        std::fs::remove_file(&other).unwrap();
        std::fs::remove_file(root.join("screen-recording-history.sqlite3")).unwrap();
        std::fs::remove_dir(invalid).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn permanent_delete_preserves_replacements_and_legacy_files() {
        let root = crate::test_temp_dir()
            .join(format!("recording-history-identity-{}", std::process::id()));
        let mut history = History::open(&root).unwrap();
        let video = root.join("recording.mp4");
        let original = root.join("moved.mp4");
        let path = video.to_str().unwrap();
        std::fs::write(&video, b"original").unwrap();
        history.record(path, 1, 2000).unwrap();
        let id = history.list().unwrap()[0].id;
        std::fs::rename(&video, &original).unwrap();
        std::fs::write(&video, b"new file").unwrap();
        assert_eq!(history.delete(id), Err("historyIdentityMismatch"));
        assert!(history.path(id).unwrap().is_some());
        assert_eq!(std::fs::read(&video).unwrap(), b"new file");
        assert_eq!(std::fs::read(&original).unwrap(), b"original");
        history
            .0
            .execute("DELETE FROM recording_file_identities", [])
            .unwrap();
        assert_eq!(history.delete(id), Err("historyIdentityMismatch"));
        history.remove(id).unwrap();
        assert!(history.path(id).unwrap().is_none());
        assert_eq!(std::fs::read(&video).unwrap(), b"new file");
        drop(history);
        std::fs::remove_file(video).unwrap();
        std::fs::remove_file(original).unwrap();
        std::fs::remove_file(root.join("screen-recording-history.sqlite3")).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn published_volume_keeps_original_identity_across_restart_and_replacement() {
        use super::super::windows_capture::TemporaryMp4;
        use std::process::Command;

        const CHILD_ROOT: &str = "TOOLKNIT_TEST_VOLUME_HISTORY_ROOT";
        if let Some(root) = std::env::var_os(CHILD_ROOT) {
            let root = std::path::PathBuf::from(root);
            crate::native_runtime::core_runtime::TEST_TOOLKNIT_APP_DATA_DIR
                .set(root.clone())
                .unwrap();
            let temporary = TemporaryMp4::create(&root).unwrap();
            std::fs::write(&temporary.path, b"first volume").unwrap();
            let (published, warning) = temporary.publish_identified(root.join("volume-001.mp4"));
            assert_eq!(warning, None);
            assert!(published.fingerprint.is_some());
            super::record_published(
                published.path.to_str().unwrap(),
                2000,
                &[500],
                published.fingerprint,
            )
            .unwrap();
            // Exit without Rust destructors or the recording-stop callback.
            std::process::exit(73);
        }
        let root =
            crate::test_temp_dir().join(format!("recording-history-volume-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "native_runtime::screen_recording::history::tests::published_volume_keeps_original_identity_across_restart_and_replacement"])
            .env(CHILD_ROOT, &root)
            .output()
            .unwrap();
        assert_eq!(
            child.status.code(),
            Some(73),
            "{}",
            String::from_utf8_lossy(&child.stdout)
        );
        let target = root.join("volume-001.mp4");
        let moved = root.join("original.mp4");
        let path = target.to_str().unwrap();
        let fingerprint = super::fingerprint(&target);
        let mut history = History::open(&root).unwrap();
        let id = history.list().unwrap()[0].id;
        let (input, markers) = history.detail(id).unwrap();
        assert_eq!(markers, [500]);
        assert_eq!(std::fs::read(&input.path).unwrap(), b"first volume");
        assert!(
            std::fs::rename(&target, &moved).is_err(),
            "native edits pin the verified file while open"
        );
        drop(input);
        std::fs::rename(&target, &moved).unwrap();
        std::fs::write(&target, b"replacement").unwrap();
        assert_eq!(history.detail(id).unwrap_err(), "historyIdentityMismatch");
        assert_eq!(history.delete(id), Err("historyIdentityMismatch"));
        assert_eq!(std::fs::read(&target).unwrap(), b"replacement");

        // A replacement between publication and database insertion also stays untrusted.
        history
            .record_with_fingerprint(path, 2, 2000, &[500], &[], None, fingerprint, &[])
            .unwrap();
        let delayed = history.list().unwrap()[0].id;
        assert_eq!(
            history.detail(delayed).unwrap_err(),
            "historyIdentityMismatch"
        );
        assert_eq!(history.delete(delayed), Err("historyIdentityMismatch"));
        assert_eq!(std::fs::read(&moved).unwrap(), b"first volume");
        drop(history);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn history_survives_reopen_caps_records_and_only_removes_metadata() {
        let root = crate::test_temp_dir()
            .join(format!("toolknit-recording-history-{}", std::process::id()));
        let db_dir = root.join("db");
        let video = root.join("recording.mp4");
        let path = video.to_str().unwrap();
        {
            let mut history = History::open(&db_dir).unwrap();
            for index in 0..HISTORY_LIMIT + 3 {
                history
                    .record(&format!("{index}.mp4"), i64::from(index), 200)
                    .unwrap();
            }
            std::fs::write(&video, b"fixture").unwrap();
            history.record(path, 1000, 2000).unwrap();
            history
                .0
                .execute_batch("DROP TABLE recording_operations")
                .unwrap();
        }
        {
            let mut history = History::open(&db_dir).unwrap();
            assert!(history.list().unwrap()[0].operation_id.is_none());
            history
                .record_chapters(
                    path,
                    1010,
                    2100,
                    &[1000, 1000, 2100],
                    &[Chapter {
                        position_ms: 1000,
                        title: "准备 = #;".into(),
                    }],
                    Some("op-0123456789abcdef0123456789abcdef"),
                )
                .unwrap();
        }
        {
            let history = History::open(&db_dir).unwrap();
            let entries = history.list().unwrap();
            assert_eq!(entries.len(), HISTORY_LIMIT as usize);
            assert_eq!(entries[0].path, path);
            assert_eq!(entries[0].duration_ms, 2100);
            assert_eq!(
                entries[0].operation_id.as_deref(),
                Some("op-0123456789abcdef0123456789abcdef")
            );
            let markers: Vec<u64> = history
                .0
                .prepare("SELECT position_ms FROM recording_markers WHERE recording_id = ?1")
                .unwrap()
                .query_map([entries[0].id], |row| row.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            assert_eq!(markers, [1000]);
            #[cfg(windows)]
            assert_eq!(
                history.titles(entries[0].id).unwrap(),
                [Chapter {
                    position_ms: 1000,
                    title: "准备 = #;".into()
                }]
            );
            assert_eq!(entries.iter().filter(|entry| entry.path == path).count(), 1);
            assert!(file(path).is_ok());
            history.remove(entries[0].id).unwrap();
            #[cfg(windows)]
            assert!(history.titles(entries[0].id).unwrap().is_empty());
            assert!(history.path(entries[0].id).unwrap().is_none());
            let links: i64 = history
                .0
                .query_row("SELECT COUNT(*) FROM recording_operations", [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(links, 0);
            assert_eq!(std::fs::read(&video).unwrap(), b"fixture");
        }
        std::fs::remove_file(&video).unwrap();
        assert!(file(path).is_err());
        std::fs::remove_file(db_dir.join("screen-recording-history.sqlite3")).unwrap();
        std::fs::remove_dir(&db_dir).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
}
