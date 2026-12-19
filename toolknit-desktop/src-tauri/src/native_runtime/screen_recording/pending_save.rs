use super::{format::Container, history, media, trace, windows_capture};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read},
    path::{Path, PathBuf},
};

const PREFIX: &str = "pending-save-";
const MAX_JOURNAL_BYTES: u64 = 512 * 1024;

#[derive(Deserialize, Serialize)]
pub(super) struct PendingSave {
    source: PathBuf,
    target: PathBuf,
    bytes: u64,
    pub(super) duration_ms: u64,
    pub(super) markers: Vec<u64>,
    pub(super) operation_id: Option<String>,
    fingerprint: Option<Vec<u8>>,
}

pub(super) fn matches(id: &str) -> bool {
    id.strip_prefix(PREFIX).is_some_and(|suffix| {
        suffix.len() == 16 && suffix.bytes().all(|byte| byte.is_ascii_hexdigit())
    })
}

fn source_id(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_str()?;
    let (name, _) = name.split_once(".partial.")?;
    let id = format!("{PREFIX}{}", name.strip_prefix("ToolKnit-")?);
    matches(&id).then_some(id)
}

fn same_extension(a: &Path, b: &Path) -> bool {
    a.extension()
        .and_then(|ext| ext.to_str())
        .zip(b.extension().and_then(|ext| ext.to_str()))
        .is_some_and(|(a, b)| a.eq_ignore_ascii_case(b))
}

pub(super) fn remember(
    source: &Path,
    target: &Path,
    duration_ms: u64,
    markers: &[u64],
    fingerprint: history::Fingerprint,
) -> Result<String, &'static str> {
    let source = source.to_path_buf();
    let id = source_id(&source).ok_or("recoveryFailed")?;
    let metadata = source.symlink_metadata().map_err(|_| "recoveryFailed")?;
    let job = PendingSave {
        source,
        target: target.to_path_buf(),
        bytes: metadata.len(),
        duration_ms,
        markers: markers.to_vec(),
        operation_id: trace::current(),
        fingerprint: Some(fingerprint.to_vec()),
    };
    if !metadata.is_file()
        || job.bytes == 0
        || !job.valid_paths(&id)
        || history::open_verified(&job.source, &job.fingerprint()?).is_err()
    {
        return Err("recoveryFailed");
    }
    job.write(&media::root()?, &id)
        .map_err(|_| "recoveryFailed")?;
    Ok(id)
}

pub(super) fn load(id: &str) -> Result<PendingSave, &'static str> {
    if !matches(id) {
        return Err("recoveryUnavailable");
    }
    PendingSave::read(&media::root()?, id).map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            "recoveryUnavailable"
        } else {
            "recoveryFailed"
        }
    })
}

pub(super) fn clear(id: &str) -> Result<(), &'static str> {
    if !matches(id) {
        return Err("recoveryFailed");
    }
    match fs::remove_file(media::root()?.join(format!("{id}.json"))) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("recoveryFailed"),
    }
}

impl PendingSave {
    fn fingerprint(&self) -> Result<history::Fingerprint, &'static str> {
        self.fingerprint
            .as_deref()
            .and_then(|value| value.try_into().ok())
            .ok_or("recoverySourceUnavailable")
    }

    fn valid_paths(&self, id: &str) -> bool {
        self.source.is_absolute()
            && self.target.is_absolute()
            && self.source.parent() == self.target.parent()
            && self.source != self.target
            && Container::known_path(&self.target)
            && same_extension(&self.source, &self.target)
            && source_id(&self.source).as_deref() == Some(id)
    }

    fn write(&self, root: &Path, id: &str) -> io::Result<()> {
        let journal = root.join(format!("{id}.json"));
        let staged = root.join(format!("{id}.tmp"));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&staged)?;
        let written = (|| {
            serde_json::to_writer(&mut file, self)?;
            file.sync_all()
        })();
        drop(file);
        let result = written.and_then(|()| {
            windows_capture::move_without_replace(&staged, &journal).map_err(io::Error::other)
        });
        if result.is_err() {
            let _ = fs::remove_file(staged);
        }
        result
    }

    fn read(root: &Path, id: &str) -> io::Result<Self> {
        let path = root.join(format!("{id}.json"));
        let metadata = path.symlink_metadata()?;
        if !metadata.is_file() || metadata.len() > MAX_JOURNAL_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "invalid recording journal",
            ));
        }
        let job: Self = serde_json::from_reader(File::open(path)?.take(MAX_JOURNAL_BYTES + 1))?;
        if !job.valid_paths(id) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "invalid recording journal",
            ));
        }
        Ok(job)
    }

    fn source_exists(&self) -> Result<bool, &'static str> {
        let Some(metadata) = media::recovery_source(
            self.source.symlink_metadata(),
            self.source.parent(),
            self.operation_id.as_deref(),
        )?
        else {
            return Ok(false);
        };
        if !metadata.is_file() || metadata.len() == 0 || metadata.len() != self.bytes {
            return Ok(false);
        }
        history::open_verified(&self.source, &self.fingerprint()?)?;
        Ok(true)
    }

    pub(super) fn recovery(&self, id: &str) -> Option<media::Recovery> {
        let (parts, source_unavailable) = match self.source_exists() {
            Ok(true) => (1, false),
            Ok(false) => return None,
            Err(_) => (0, true),
        };
        Some(media::Recovery {
            id: id.to_owned(),
            name: self.target.file_name()?.to_str()?.to_owned(),
            parts,
            source_unavailable,
            operation_id: self.operation_id.clone().filter(|id| trace::valid(id)),
            kind: Some("pending-save"),
        })
    }

    pub(super) fn save(
        &self,
        destination: Option<&str>,
    ) -> Result<windows_capture::PublishedRecording, &'static str> {
        if !self.source_exists()? {
            return Err("recoveryUnavailable");
        }
        let file = history::open_verified(&self.source, &self.fingerprint()?)?;
        let path = destination
            .or_else(|| self.target.to_str())
            .ok_or("invalidPath")?;
        save_open_copy(&self.source, file, path)
    }
}

pub(super) fn save_copy(
    source: &Path,
    fingerprint: &history::Fingerprint,
    destination: &str,
) -> Result<windows_capture::PublishedRecording, &'static str> {
    let file = history::open_verified(source, fingerprint)?;
    save_open_copy(source, file, destination)
}

fn save_open_copy(
    source: &Path,
    file: File,
    destination: &str,
) -> Result<windows_capture::PublishedRecording, &'static str> {
    let target = windows_capture::destination(destination)?;
    if !same_extension(source, &target) {
        return Err("invalidVideoOutput");
    }
    let mut output = windows_capture::copy_open_recording(file, &target)?;
    output.path = PathBuf::from(destination);
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    const TEST_ROOT: &str = "TOOLKNIT_PENDING_SAVE_TEST_ROOT";
    const TEST_PHASE: &str = "TOOLKNIT_PENDING_SAVE_TEST_PHASE";
    const OPERATION: &str = "op-0123456789abcdef0123456789abcdef";
    const VIDEO: &[u8] = b"completed recording";

    #[test]
    fn pending_save_can_be_reloaded_and_retried_after_publish_fails() {
        if let Some(root) = std::env::var_os(TEST_ROOT) {
            let root = PathBuf::from(root);
            assert!(root.starts_with(crate::test_temp_dir()));
            crate::native_runtime::core_runtime::TEST_TOOLKNIT_APP_DATA_DIR
                .set(root.clone())
                .unwrap();
            match std::env::var(TEST_PHASE).as_deref() {
                Ok("publish") => publish(&root),
                Ok("recover") => recover(&root),
                _ => panic!("invalid pending save test phase"),
            }
            return;
        }

        let mut random = [0; 8];
        getrandom::getrandom(&mut random).unwrap();
        let root = crate::test_temp_dir().join(format!("pending-save-{}", hex::encode(random)));
        fs::create_dir_all(root.join("alternate")).unwrap();
        let (_, test_module) = module_path!().split_once("::").unwrap();
        let test_name =
            format!("{test_module}::pending_save_can_be_reloaded_and_retried_after_publish_fails");
        for phase in ["publish", "recover"] {
            let status = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", &test_name])
                .env(TEST_ROOT, &root)
                .env(TEST_PHASE, phase)
                .status()
                .unwrap();
            assert!(status.success(), "pending save test phase {phase} failed");
        }
        assert_eq!(
            fs::read(root.join("alternate").join("recording.mp4")).unwrap(),
            VIDEO
        );
    }

    fn publish(root: &Path) {
        let original = root.join("original");
        fs::create_dir(&original).unwrap();
        let target = original.join("recording.mp4");
        fs::write(&target, b"existing file").unwrap();
        let temp = windows_capture::TemporaryMp4::create(&original).unwrap();
        fs::write(&temp.path, VIDEO).unwrap();
        let (source, warning) = temp.publish(target.clone());
        assert_eq!(warning, Some("savedTemporary"));
        trace::worker(Some(OPERATION.to_owned()), || {
            remember(
                &source,
                &target,
                2700,
                &[600, 1800],
                history::fingerprint(&source).unwrap(),
            )
            .unwrap();
        });
    }

    fn recover(root: &Path) {
        let entries = media::recoveries().unwrap();
        assert_eq!(entries.len(), 1);
        let entry = &entries[0];
        assert_eq!(entry.kind, Some("pending-save"));
        assert_eq!(entry.name, "recording.mp4");
        assert_eq!(entry.operation_id.as_deref(), Some(OPERATION));
        let job = load(&entry.id).unwrap();
        assert_eq!(job.duration_ms, 2700);
        assert_eq!(job.markers, [600, 1800]);
        assert_eq!(job.save(None).unwrap_err(), "fileExists");
        assert_eq!(fs::read(&job.target).unwrap(), b"existing file");
        assert_eq!(media::recoveries().unwrap().len(), 1);

        let original = root.join("original");
        let disconnected = root.join("disconnected");
        fs::rename(&original, &disconnected).unwrap();
        let unavailable = media::recoveries().unwrap();
        assert_eq!(unavailable.len(), 1);
        assert_eq!(unavailable[0].id, entry.id);
        assert_eq!(unavailable[0].operation_id.as_deref(), Some(OPERATION));
        assert!(unavailable[0].source_unavailable);
        assert_eq!(job.save(None).unwrap_err(), "recoverySourceUnavailable");
        fs::rename(&disconnected, &original).unwrap();
        assert!(!media::recoveries().unwrap()[0].source_unavailable);

        let alternate = root.join("alternate").join("recording.mp4");
        assert_eq!(job.save(alternate.to_str()).unwrap().path, alternate);
        assert_eq!(fs::read(alternate).unwrap(), VIDEO);
        assert_eq!(fs::read(&job.source).unwrap(), VIDEO);
        fs::remove_file(&job.source).unwrap();
        fs::write(&job.source, b"different recording").unwrap();
        let replaced_destination = root.join("alternate").join("replaced.mp4");
        assert_eq!(
            job.save(replaced_destination.to_str()).unwrap_err(),
            "recoverySourceUnavailable"
        );
        assert!(!replaced_destination.exists());
        assert_eq!(
            save_copy(
                &job.source,
                &job.fingerprint().unwrap(),
                root.join("alternate").join("retry.mp4").to_str().unwrap()
            )
            .unwrap_err(),
            "recoverySourceUnavailable"
        );
        assert!(!root.join("alternate").join("retry.mp4").exists());
        assert_eq!(media::recoveries().unwrap().len(), 1);
        fs::remove_file(&job.source).unwrap();
        assert!(media::recoveries().unwrap().is_empty());
        assert_eq!(job.save(None).unwrap_err(), "recoveryUnavailable");
        clear(&entry.id).unwrap();
        assert_eq!(load(&entry.id).err(), Some("recoveryUnavailable"));
    }
}
