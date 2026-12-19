use std::{
    fs::{File, OpenOptions},
    io::{self, ErrorKind},
    mem::size_of_val,
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::Path,
};
use windows::Win32::{
    Foundation::{BOOLEAN, HANDLE},
    Storage::FileSystem::{
        FileDispositionInfo, FileIdInfo, GetFileInformationByHandleEx, SetFileInformationByHandle,
        DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_DISPOSITION_INFO, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_ID_INFO, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    },
};

fn io_error(error: windows::core::Error) -> io::Error {
    let code = error.code().0 as u32;
    if code >> 16 == 0x8007 {
        return io::Error::from_raw_os_error((code & 0xffff) as i32);
    }
    io::Error::other(error)
}

pub(super) fn open(path: &str, delete: bool) -> io::Result<File> {
    let path = Path::new(path);
    if !path.is_absolute() || !super::super::format::Container::known_path(path) {
        return Err(io::Error::new(
            ErrorKind::InvalidInput,
            "Invalid recording path",
        ));
    }
    let mut options = OpenOptions::new();
    options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0);
    if delete {
        options
            .access_mode(FILE_READ_ATTRIBUTES.0 | DELETE.0)
            .share_mode(FILE_SHARE_READ.0);
    } else {
        options
            .access_mode(FILE_READ_ATTRIBUTES.0)
            .share_mode(FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0 | FILE_SHARE_DELETE.0);
    }
    options.open(path)
}

pub(super) fn open_for_read(path: &Path) -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)
}

pub(super) fn fingerprint(file: &File) -> io::Result<super::Fingerprint> {
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
        return Err(io::Error::new(
            ErrorKind::InvalidInput,
            "Expected a regular recording file",
        ));
    }
    let handle = HANDLE(file.as_raw_handle() as isize);
    let mut id = FILE_ID_INFO::default();
    unsafe {
        GetFileInformationByHandleEx(
            handle,
            FileIdInfo,
            (&mut id as *mut FILE_ID_INFO).cast(),
            size_of_val(&id) as u32,
        )
    }
    .map_err(io_error)?;
    if id.FileId.Identifier == [0; 16] {
        return Err(io::Error::new(
            ErrorKind::Unsupported,
            "File identity unavailable",
        ));
    }
    let mut result = [0; 48];
    result[0..8].copy_from_slice(&id.VolumeSerialNumber.to_le_bytes());
    result[8..24].copy_from_slice(&id.FileId.Identifier);
    result[24..32].copy_from_slice(&metadata.creation_time().to_le_bytes());
    result[32..40].copy_from_slice(&metadata.last_write_time().to_le_bytes());
    result[40..48].copy_from_slice(&metadata.file_size().to_le_bytes());
    Ok(result)
}

pub(super) fn delete(file: File) -> io::Result<()> {
    let handle = HANDLE(file.as_raw_handle() as isize);
    let disposition = FILE_DISPOSITION_INFO {
        DeleteFile: BOOLEAN(1),
    };
    // Delete the verified object through its open handle.
    unsafe {
        SetFileInformationByHandle(
            handle,
            FileDispositionInfo,
            (&disposition as *const FILE_DISPOSITION_INFO).cast(),
            size_of_val(&disposition) as u32,
        )
    }
    .map_err(io_error)
}
