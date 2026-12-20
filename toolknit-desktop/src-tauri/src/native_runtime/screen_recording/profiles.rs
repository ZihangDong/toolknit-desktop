use super::{windows_capture, AudioOptions, RecordingOptions, Region};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

const LIMIT: usize = 24;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Profile {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) source: String,
    pub(super) title: Option<String>,
    pub(super) region: Option<Region>,
    pub(super) path: String,
    pub(super) audio: AudioOptions,
    pub(super) options: RecordingOptions,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Profiles {
    pub(super) selected: Option<String>,
    pub(super) items: Vec<Profile>,
}

fn report(error: impl std::fmt::Display) -> &'static str {
    super::diagnostics::warn("TK-REC-007", "profile-storage", error);
    "profilesFailed"
}

fn database() -> Result<Connection, &'static str> {
    let root = crate::native_runtime::toolknit_app_data_dir().map_err(report)?;
    fs::create_dir_all(&root).map_err(report)?;
    let db = Connection::open(root.join("screen-recording-profiles.sqlite3")).map_err(report)?;
    db.busy_timeout(std::time::Duration::from_secs(2))
        .map_err(report)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS profiles (
            id TEXT PRIMARY KEY, name TEXT COLLATE NOCASE UNIQUE NOT NULL, data TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS selection (slot INTEGER PRIMARY KEY CHECK(slot = 1), profile_id TEXT NOT NULL);",
    ).map_err(report)?;
    Ok(db)
}

pub(super) fn list() -> Result<Profiles, &'static str> {
    let db = database()?;
    let selected = db
        .query_row(
            "SELECT profile_id FROM selection WHERE slot = 1",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(report)?;
    let mut query = db
        .prepare("SELECT data FROM profiles ORDER BY name")
        .map_err(report)?;
    let items = query
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(report)?
        .map(|row| serde_json::from_str(&row.map_err(report)?).map_err(report))
        .collect::<Result<_, _>>()?;
    Ok(Profiles { selected, items })
}

pub(super) fn load(id: Option<&str>) -> Result<Profile, &'static str> {
    let db = database()?;
    let data: String = match id {
        Some(id) => db.query_row("SELECT data FROM profiles WHERE id = ?1", [id], |row| {
            row.get(0)
        }),
        None => db.query_row(
            "SELECT data FROM profiles JOIN selection ON id = profile_id WHERE slot = 1",
            [],
            |row| row.get(0),
        ),
    }
    .optional()
    .map_err(report)?
    .ok_or("profileMissing")?;
    serde_json::from_str(&data).map_err(report)
}

pub(super) fn save(mut profile: Profile) -> Result<(), &'static str> {
    profile.options.validate_limits()?;
    profile.name = profile.name.trim().to_owned();
    if profile.name.is_empty() || profile.name.chars().count() > 72 {
        return Err("profileNameInvalid");
    }
    let requested = Path::new(&profile.path);
    if !requested.is_absolute() || !requested.parent().is_some_and(Path::is_dir) {
        return Err("invalidPath");
    }
    if !profile.options.output.valid() || !profile.options.output.matches_path(requested) {
        return Err("invalidVideoOutput");
    }
    let mut db = database()?;
    let transaction = db.transaction().map_err(report)?;
    let existing = transaction
        .query_row(
            "SELECT id FROM profiles WHERE name = ?1",
            [&profile.name],
            |row| row.get(0),
        )
        .optional()
        .map_err(report)?;
    profile.id = if let Some(id) = existing {
        id
    } else {
        let count: usize = transaction
            .query_row("SELECT COUNT(*) FROM profiles", [], |row| row.get(0))
            .map_err(report)?;
        if count >= LIMIT {
            return Err("profileLimit");
        }
        let mut random = [0; 8];
        getrandom::getrandom(&mut random).map_err(report)?;
        hex::encode(random)
    };
    let data = serde_json::to_string(&profile).map_err(report)?;
    transaction
        .execute(
            "INSERT OR REPLACE INTO profiles (id, name, data) VALUES (?1, ?2, ?3)",
            params![profile.id, profile.name, data],
        )
        .map_err(report)?;
    select_in(&transaction, &profile.id)?;
    transaction.commit().map_err(report)
}

fn select_in(db: &Connection, id: &str) -> Result<(), &'static str> {
    if id.is_empty() {
        db.execute("DELETE FROM selection", []).map_err(report)?;
        return Ok(());
    }
    let inserted = db
        .execute(
            "INSERT OR REPLACE INTO selection SELECT 1, id FROM profiles WHERE id = ?1",
            [id],
        )
        .map_err(report)?;
    if inserted == 0 {
        return Err("profileMissing");
    }
    Ok(())
}

pub(super) fn select(id: &str) -> Result<(), &'static str> {
    select_in(&database()?, id)
}

pub(super) fn remove(id: &str) -> Result<(), &'static str> {
    let mut db = database()?;
    let transaction = db.transaction().map_err(report)?;
    transaction
        .execute("DELETE FROM selection WHERE profile_id = ?1", [id])
        .map_err(report)?;
    transaction
        .execute("DELETE FROM profiles WHERE id = ?1", [id])
        .map_err(report)?;
    transaction.commit().map_err(report)
}

impl Profile {
    pub(super) fn resolve(&self) -> Result<(String, String), &'static str> {
        let source = if self.source == "region" {
            self.source.clone()
        } else {
            windows_capture::resolve_profile_source(&self.source, self.title.as_deref())?
        };
        let target = Path::new(&self.path);
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(report)?
            .as_secs();
        let mut random = [0; 4];
        getrandom::getrandom(&mut random).map_err(report)?;
        let prefix = target
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or("ToolKnit");
        let extension = self.options.output.container.extension();
        let file = target.with_file_name(format!(
            "{prefix}-{stamp}-{}.{extension}",
            hex::encode(random)
        ));
        Ok((source, file.to_string_lossy().into_owned()))
    }
}
