use super::*;
use std::collections::HashSet;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

const MAX_ENTRIES: usize = 20_000;
const MAX_TOTAL: u64 = 10 * 1024 * 1024 * 1024;

fn safe_component(value: &str) -> bool {
    if value.is_empty()
        || matches!(value, "." | "..")
        || value.ends_with([' ', '.'])
        || value
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
    {
        return false;
    }
    let name = value
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !matches!(
        name.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) && !name
        .strip_prefix("COM")
        .or_else(|| name.strip_prefix("LPT"))
        .is_some_and(|suffix| {
            matches!(
                suffix,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
}
fn relative(name: &str) -> Result<PathBuf, String> {
    let normalized = name.replace('\\', "/");
    let mut path = PathBuf::new();
    for part in normalized.trim_end_matches('/').split('/') {
        if !safe_component(part) {
            return Err("Unsafe archive entry".into());
        }
        path.push(part);
    }
    if path.as_os_str().is_empty() {
        return Err("Empty archive entry".into());
    }
    Ok(path)
}
pub(super) fn is_link(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    metadata.file_type().is_symlink()
}
struct Item {
    source: PathBuf,
    name: String,
    directory: bool,
    size: u64,
}
fn walk(
    source: &Path,
    name: String,
    items: &mut Vec<Item>,
    total: &mut u64,
    cancel: &AtomicBool,
) -> Result<(), String> {
    check(cancel)?;
    let metadata = fs::symlink_metadata(source).map_err(|e| e.to_string())?;
    if is_link(&metadata) || (!metadata.is_dir() && !metadata.is_file()) {
        return Err("Archive links and special files are unsupported".into());
    }
    if items.len() >= MAX_ENTRIES {
        return Err("Too many archive entries".into());
    }
    relative(&name)?;
    let directory = metadata.is_dir();
    let size = if directory { 0 } else { metadata.len() };
    *total = total.checked_add(size).ok_or("Archive size overflow")?;
    if *total > MAX_TOTAL {
        return Err("Archive exceeds 10 GB limit".into());
    }
    items.push(Item {
        source: source.to_path_buf(),
        name: name.clone(),
        directory,
        size,
    });
    if directory {
        for entry in fs::read_dir(source).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let component = entry
                .file_name()
                .into_string()
                .map_err(|_| "Invalid entry name")?;
            walk(
                &entry.path(),
                format!("{name}/{component}"),
                items,
                total,
                cancel,
            )?;
        }
    }
    Ok(())
}
fn seven_zip() -> Result<PathBuf, String> {
    let locations = [
        std::env::var_os("ProgramFiles"),
        std::env::var_os("ProgramFiles(x86)"),
    ]
    .into_iter()
    .flatten()
    .map(|base| PathBuf::from(base).join("7-Zip/7z.exe"))
    .collect();
    find_program("", &["7z.exe", "7za.exe", "7z", "7zz"], locations)
}

pub(super) fn create(
    request: &ExpandedRequest,
    output: &Path,
    cancel: &AtomicBool,
) -> Result<ExpandedResult, String> {
    if request.inputs.is_empty() {
        return Err("Select files or folders".into());
    }
    let mut items = Vec::new();
    let mut total = 0;
    let mut roots = Vec::new();
    for input in &request.inputs {
        let original = Path::new(input);
        let metadata = fs::symlink_metadata(original).map_err(|e| e.to_string())?;
        if is_link(&metadata) {
            return Err("Archive links are unsupported".into());
        }
        let path = original.canonicalize().map_err(|e| e.to_string())?;
        if metadata.is_dir() && output.starts_with(&path) {
            return Err("Select an output directory outside the source folder".into());
        }
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("Invalid file name")?
            .to_string();
        walk(&path, name, &mut items, &mut total, cancel)?;
        roots.push(path);
    }
    let mut names = HashSet::new();
    if items
        .iter()
        .any(|item| !names.insert(item.name.to_ascii_lowercase()))
    {
        return Err("Duplicate names in archive; rename or select separately".into());
    }
    let name = if request.name.trim().is_empty() {
        "ToolKnit-archive".to_string()
    } else {
        normalize_image_stitch_output_name(Some(request.name.trim()))
            .map_err(|_| "Invalid archive name")?
    };
    if !safe_component(&name) {
        return Err("Invalid archive name".into());
    }
    let stage = Stage::new(output)?;
    match request.format.as_str() {
        "zip" => {
            let temp = stage.path.join("archive.zip");
            let mut writer = ZipWriter::new(File::create(&temp).map_err(|e| e.to_string())?);
            let options = SimpleFileOptions::default()
                .compression_method(CompressionMethod::Deflated)
                .large_file(total > u32::MAX as u64);
            for item in items {
                check(cancel)?;
                if item.directory {
                    writer
                        .add_directory(format!("{}/", item.name), options)
                        .map_err(|e| e.to_string())?;
                } else {
                    writer
                        .start_file(item.name, options)
                        .map_err(|e| e.to_string())?;
                    let input = File::open(item.source).map_err(|e| e.to_string())?;
                    if copy_bounded(input, &mut writer, item.size, cancel)? != item.size {
                        return Err("Source changed during compression".into());
                    }
                }
            }
            writer.finish().map_err(|e| e.to_string())?;
            check(cancel)?;
            Ok(ExpandedResult::new(
                vec![publish(&temp, output, &name, ".zip")?],
                String::new(),
            ))
        }
        "7z" => {
            let temp = stage.path.join("archive.7z");
            let mut cmd = Command::new(seven_zip()?);
            cmd.args(["a", "-t7z", "-mx=5", "-sccUTF-8"])
                .arg(&temp)
                .arg("--")
                .args(roots);
            run(&mut cmd, &stage.path, cancel, false)?;
            check(cancel)?;
            Ok(ExpandedResult::new(
                vec![publish(&temp, output, &name, ".7z")?],
                String::new(),
            ))
        }
        _ => Err("Unsupported archive format".into()),
    }
}

fn zip_extract(input: &Path, directory: &Path, cancel: &AtomicBool) -> Result<(), String> {
    let mut archive = ZipArchive::new(File::open(input).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    if archive.len() > MAX_ENTRIES {
        return Err("Too many archive entries".into());
    }
    let mut total = 0u64;
    let mut names = HashSet::new();
    for index in 0..archive.len() {
        check(cancel)?;
        let mut entry = archive.by_index(index).map_err(|e| e.to_string())?;
        let name = relative(&entry.name().map_err(|error| error.to_string())?)?;
        if entry.enclosed_name().is_none()
            || entry.unix_mode().is_some_and(|mode| {
                let kind = mode & 0o170000;
                kind != 0 && kind != 0o100000 && kind != 0o040000
            })
        {
            return Err("Unsafe archive entry".into());
        }
        if !names.insert(name.to_string_lossy().to_ascii_lowercase()) {
            return Err("Duplicate archive entry".into());
        }
        total = total
            .checked_add(entry.size())
            .ok_or("Archive size overflow")?;
        if total > MAX_TOTAL {
            return Err("Archive expansion exceeds limit".into());
        }
        let destination = directory.join(name);
        if entry.is_dir() {
            fs::create_dir_all(destination).map_err(|e| e.to_string())?;
            continue;
        }
        fs::create_dir_all(destination.parent().ok_or("Invalid output path")?)
            .map_err(|e| e.to_string())?;
        let size = entry.size();
        let file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(destination)
            .map_err(|e| e.to_string())?;
        if copy_bounded(&mut entry, file, size, cancel)? != size {
            return Err("Truncated archive entry".into());
        }
    }
    Ok(())
}
fn validate_listing(listing: &str) -> Result<(), String> {
    let mut names = HashSet::new();
    let mut bytes = 0u64;
    let mut entries = 0;
    for line in listing.lines() {
        if let Some(name) = line.strip_prefix("Path = ") {
            let path = relative(name)?;
            if !names.insert(path.to_string_lossy().to_ascii_lowercase()) {
                return Err("Duplicate archive entry".into());
            }
            entries += 1;
        } else if let Some(value) = line.strip_prefix("Size = ") {
            if !value.is_empty() {
                bytes = bytes
                    .checked_add(value.parse::<u64>().map_err(|_| "Invalid archive size")?)
                    .ok_or("Archive size overflow")?;
            }
        } else if line.starts_with("Symbolic Link = ")
            || line.starts_with("Hard Link = ")
            || line.starts_with("Reparse Point = ")
            || line.strip_prefix("Attributes = ").is_some_and(|v| {
                v.split_whitespace()
                    .any(|word| word.starts_with('l') || word.contains('L'))
            })
        {
            return Err("Archive links are unsupported".into());
        }
        if entries > MAX_ENTRIES || bytes > MAX_TOTAL {
            return Err("Archive expansion exceeds limit".into());
        }
    }
    if entries == 0 {
        return Err("Archive listing did not contain valid entries".into());
    }
    Ok(())
}
fn other_extract(
    input: &Path,
    directory: &Path,
    stage: &Path,
    cancel: &AtomicBool,
) -> Result<(), String> {
    // Keep the archive immutable between the listing and extraction on Windows.
    #[cfg(windows)]
    let _source_guard = {
        use std::os::windows::fs::OpenOptionsExt;
        fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(input)
            .map_err(|e| e.to_string())?
    };
    let tool = seven_zip()?;
    let mut listing = Command::new(&tool);
    listing
        .args(["l", "-slt", "-ba", "-sccUTF-8", "--"])
        .arg(input);
    validate_listing(&run(&mut listing, stage, cancel, false)?)?;
    let mut command = Command::new(tool);
    command
        .args(["x", "-y", "-aoa", "-sccUTF-8"])
        .arg(format!("-o{}", cleanup_display_path(directory)))
        .arg("--")
        .arg(input);
    run(&mut command, stage, cancel, false)?;
    let mut checked = Vec::new();
    let mut total = 0;
    for entry in fs::read_dir(directory).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        walk(
            &entry.path(),
            entry.file_name().to_string_lossy().into_owned(),
            &mut checked,
            &mut total,
            cancel,
        )?;
    }
    Ok(())
}

pub(super) fn extract(
    request: &ExpandedRequest,
    output: &Path,
    cancel: &AtomicBool,
) -> Result<ExpandedResult, String> {
    if request.inputs.is_empty() {
        return Err("Select an archive".into());
    }
    let mut outputs = Vec::new();
    for input in &request.inputs {
        check(cancel)?;
        let path = regular(input, MAX_TOTAL)?;
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let stage = Stage::new(output)?;
        let directory = stage.path.join("extracted");
        fs::create_dir(&directory).map_err(|e| e.to_string())?;
        if ext == "zip" {
            zip_extract(&path, &directory, cancel)?;
        } else if matches!(ext.as_str(), "7z" | "rar" | "gz" | "tar" | "bz2" | "xz") {
            other_extract(&path, &directory, &stage.path, cancel)?;
        } else {
            return Err("Unsupported archive format".into());
        }
        check(cancel)?;
        let name = format!("{}-extracted", stem(&path));
        let mut published = None;
        for index in 0..10000 {
            let target = output.join(if index == 0 {
                name.clone()
            } else {
                format!("{name}_{index}")
            });
            if target.exists() {
                continue;
            }
            match move_output(&directory, &target) {
                Ok(()) => {
                    published = Some(target);
                    break;
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error.to_string()),
            }
        }
        outputs.push(published.ok_or("Could not publish extracted folder")?);
    }
    Ok(ExpandedResult::new(outputs, String::new()))
}
