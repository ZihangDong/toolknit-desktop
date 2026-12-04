use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, ErrorKind},
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const HISTORY_LIMIT: u32 = 50;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Entry {
    pub(super) id: i64,
    path: String,
    saved_at_ms: i64,
    duration_ms: u64,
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
        self.record_chapters(path, saved_at_ms, duration_ms, markers, &[])
    }

    fn record_chapters(
        &mut self,
        path: &str,
        saved_at_ms: i64,
        duration_ms: u64,
        markers: &[u64],
        chapters: &[Chapter],
    ) -> rusqlite::Result<()> {
        let transaction = self.0.transaction()?;
        transaction.execute(
            "INSERT OR REPLACE INTO recordings (path, saved_at_ms, duration_ms)
             VALUES (?1, ?2, ?3)",
            params![path, saved_at_ms, duration_ms],
        )?;
        let id = transaction.last_insert_rowid();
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
            "SELECT id, path, saved_at_ms, duration_ms FROM recordings ORDER BY id DESC LIMIT ?1",
        )?;
        let rows = query.query_map([HISTORY_LIMIT], |row| {
            Ok(Entry {
                id: row.get(0)?,
                path: row.get(1)?,
                saved_at_ms: row.get(2)?,
                duration_ms: row.get(3)?,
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

    fn remove(&self, id: i64) -> rusqlite::Result<()> {
        self.0
            .execute("DELETE FROM recordings WHERE id = ?1", [id])?;
        Ok(())
    }

    fn delete(&mut self, id: i64) -> Result<(String, bool), &'static str> {
        let transaction = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(report)?;
        let path: String = transaction
            .query_row("SELECT path FROM recordings WHERE id = ?1", [id], |row| {
                row.get(0)
            })
            .optional()
            .map_err(report)?
            .ok_or("historyFileUnavailable")?;
        let exists = match checked_file(&path) {
            Ok(_) => true,
            Err(error) if error.kind() == ErrorKind::NotFound => false,
            Err(error) => return Err(report_delete(error)),
        };
        transaction
            .execute("DELETE FROM recordings WHERE id = ?1", [id])
            .map_err(report)?;
        let deleted = if exists {
            match fs::remove_file(&path) {
                Ok(()) => true,
                Err(error) if error.kind() == ErrorKind::NotFound => false,
                Err(error) => return Err(report_delete(error)),
            }
        } else {
            false
        };
        transaction.commit().map_err(report)?;
        Ok((path, deleted))
    }
}

fn report(error: impl std::fmt::Display) -> &'static str {
    log::warn!("Screen recording history: {error}");
    "historyUnavailable"
}

fn current_history() -> Result<History, &'static str> {
    let directory = crate::native_runtime::toolknit_app_data_dir().map_err(report)?;
    History::open(&directory).map_err(report)
}

pub(super) fn record(path: &str, duration_ms: u64) -> Result<(), &'static str> {
    record_marked(path, duration_ms, &[])
}

pub(super) fn record_marked(
    path: &str,
    duration_ms: u64,
    markers: &[u64],
) -> Result<(), &'static str> {
    record_chapters(path, duration_ms, markers, &[])
}

pub(super) fn record_chapters(
    path: &str,
    duration_ms: u64,
    markers: &[u64],
    chapters: &[Chapter],
) -> Result<(), &'static str> {
    let saved_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_millis() as i64);
    current_history()?
        .record_chapters(path, saved_at_ms, duration_ms, markers, chapters)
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

fn report_delete(error: io::Error) -> &'static str {
    log::warn!("Could not delete screen recording: {error}");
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
pub(super) fn detail(id: i64) -> Result<(PathBuf, Vec<u64>), &'static str> {
    let history = current_history()?;
    let path = history
        .path(id)
        .map_err(report)?
        .ok_or("historyFileUnavailable")?;
    let mut statement = history.0.prepare(
        "SELECT position_ms FROM recording_markers WHERE recording_id = ?1 ORDER BY position_ms",
    ).map_err(report)?;
    let markers = statement
        .query_map([id], |row| row.get(0))
        .map_err(report)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(report)?;
    Ok((file(&path)?, markers))
}

pub(super) fn open(id: i64, reveal: bool) -> Result<(), &'static str> {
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
                .record_chapters(
                    path,
                    1010,
                    2100,
                    &[1000, 1000, 2100],
                    &[Chapter {
                        position_ms: 1000,
                        title: "准备 = #;".into(),
                    }],
                )
                .unwrap();
        }
        {
            let history = History::open(&db_dir).unwrap();
            let entries = history.list().unwrap();
            assert_eq!(entries.len(), HISTORY_LIMIT as usize);
            assert_eq!(entries[0].path, path);
            assert_eq!(entries[0].duration_ms, 2100);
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
            assert_eq!(std::fs::read(&video).unwrap(), b"fixture");
        }
        std::fs::remove_file(&video).unwrap();
        assert!(file(path).is_err());
        std::fs::remove_file(db_dir.join("screen-recording-history.sqlite3")).unwrap();
        std::fs::remove_dir(&db_dir).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
}
