use super::*;

struct Fixture(std::path::PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = crate::test_temp_dir().join(format!(
            "toolknit-lo-install-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
    fn runtime(&self, name: &str) -> std::path::PathBuf {
        let root = self.0.join(name);
        std::fs::create_dir_all(root.join("program")).unwrap();
        std::fs::create_dir_all(root.join("System64")).unwrap();
        std::fs::write(root.join("program/soffice.com"), b"test executable").unwrap();
        for name in MSVC_DLLS {
            std::fs::write(root.join("System64").join(name), name.as_bytes()).unwrap();
        }
        root
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn libreoffice_install_deploys_complete_crt_beside_executable() {
    let fixture = Fixture::new();
    let root = fixture.runtime("staged");
    ensure_app_local_libraries(&root).unwrap();
    for name in MSVC_DLLS {
        assert_eq!(
            std::fs::read(root.join("program").join(name)).unwrap(),
            name.as_bytes()
        );
    }
    ensure_app_local_libraries(&root).unwrap();
    // Existing extracted installations receive the same repair without MSI/network.
    std::fs::remove_file(root.join("program/vcruntime140_1.dll")).unwrap();
    ensure_app_local_libraries(&root).unwrap();
    assert!(root.join("program/vcruntime140_1.dll").is_file());
    std::fs::write(root.join("program/msvcp140.dll"), b"partial").unwrap();
    ensure_app_local_libraries(&root).unwrap();
    assert_eq!(
        std::fs::read(root.join("program/msvcp140.dll")).unwrap(),
        b"msvcp140.dll"
    );
}

#[test]
fn libreoffice_install_rejects_incomplete_crt_before_copying() {
    let fixture = Fixture::new();
    let root = fixture.runtime("staged");
    std::fs::remove_file(root.join("System64/vcruntime140_1.dll")).unwrap();
    assert!(ensure_app_local_libraries(&root)
        .unwrap_err()
        .contains("vcruntime140_1.dll"));
    assert!(!root.join("program/msvcp140.dll").exists());
}

#[test]
fn libreoffice_install_cancellation_does_not_publish() {
    let fixture = Fixture::new();
    let staged = fixture.runtime("staged");
    let destination = fixture.0.join("current");
    assert_eq!(
        publish_validated_runtime(&staged, &destination, || true).unwrap_err(),
        "dependency-download:cancelled"
    );
    assert!(!destination.exists());
}

#[test]
fn libreoffice_install_restores_previous_on_publish_failure() {
    let fixture = Fixture::new();
    let destination = fixture.runtime("current");
    std::fs::write(destination.join("original"), b"keep").unwrap();
    let result = publish_validated_runtime(&fixture.0.join("missing"), &destination, || false);
    assert!(result
        .unwrap_err()
        .starts_with("libreoffice-runtime:publish:"));
    assert!(destination.join("original").is_file());
}

#[test]
fn libreoffice_install_rejects_zip_path_traversal_and_preserves_runtime() {
    let fixture = Fixture::new();
    let archive = fixture.0.join("invalid.zip");
    let mut writer = zip::ZipWriter::new(std::fs::File::create(&archive).unwrap());
    writer
        .start_file("../escape.txt", zip::write::SimpleFileOptions::default())
        .unwrap();
    writer.write_all(b"escape").unwrap();
    writer.finish().unwrap();
    let destination = fixture.runtime("current");
    assert_eq!(
        extract_and_validate(&archive, &destination, |_, _| {}).unwrap_err(),
        "libreoffice-runtime:extract:entry"
    );
    assert!(!fixture.0.join("escape.txt").exists());
    assert!(destination.join("program/soffice.com").is_file());
    assert_eq!(std::fs::read_dir(&fixture.0).unwrap().count(), 2);
}

#[test]
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
#[ignore = "requires the published ZIP via TOOLKNIT_OFFICE_INSTALL_TEST_ZIP"]
fn libreoffice_install_cloud_zip_converts_to_pdf() {
    let fixture = Fixture::new();
    let archive =
        std::path::PathBuf::from(std::env::var_os("TOOLKNIT_OFFICE_INSTALL_TEST_ZIP").unwrap());
    assert_eq!(
        std::fs::metadata(&archive).unwrap().len(),
        LIBREOFFICE_ARCHIVE_BYTES
    );
    assert_eq!(sha256_file(&archive).unwrap(), LIBREOFFICE_ARCHIVE_SHA256);
    let destination = fixture.0.join("office");
    let mut progress = Vec::new();
    extract_and_validate(&archive, &destination, |phase, value| {
        progress.push((phase.to_string(), value))
    })
    .unwrap();
    assert!(progress
        .iter()
        .any(|(phase, value)| phase == "installing" && value.extracted_files > 0));
    assert_eq!(progress.last().unwrap().0, "verifying");
    assert!(progress.last().unwrap().1.extracted_files > 1000);
    assert_eq!(std::fs::read_dir(&fixture.0).unwrap().count(), 1);

    let executable = destination.join("runtime/program/soffice.com");
    let input = fixture.0.join("conversion.csv");
    std::fs::write(&input, "name,value\r\nToolKnit,1\r\n").unwrap();
    let profile = super::super::super::office::file_url_for_libreoffice(&fixture.0.join("profile"));
    let output = std::process::Command::new(executable)
        .arg(format!("-env:UserInstallation={profile}"))
        .args(["--headless", "--convert-to", "pdf", "--outdir"])
        .arg(&fixture.0)
        .arg(&input)
        .output()
        .unwrap();
    assert!(output.status.success(), "soffice output: {output:?}");
    assert!(std::fs::read(fixture.0.join("conversion.pdf"))
        .unwrap()
        .starts_with(b"%PDF-"));
}
