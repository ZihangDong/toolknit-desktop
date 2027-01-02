use super::*;

fn convert(
    mut command: Command,
    input: &Path,
    workdir: &Path,
    cancel: &AtomicBool,
) -> Result<(ExitStatus, String), String> {
    command
        .args([
            "-dSAFER",
            "-dBATCH",
            "-dNOPAUSE",
            "-sDEVICE=pdfwrite",
            "-dNoOutputFonts",
            "-sOutputFile=output.pdf",
        ])
        .arg(input);
    run_process(&mut command, workdir, cancel)
}

pub(super) fn outline(
    program: &Path,
    input: &Path,
    workdir: &Path,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let (exit, log) = convert(Command::new(program), input, workdir, cancel)?;
    if exit.success() {
        return Ok(());
    }
    #[cfg(windows)]
    if loader_failed(exit) {
        #[cfg(target_arch = "x86_64")]
        if program
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case("gswin64c.exe"))
        {
            let runtime = stage_x64_runtime(program, cancel).map_err(|error| {
                format!("Ghostscript 无法启动 ({exit})，随附运行库准备失败：{error}")
            })?;
            let mut command = Command::new(runtime.path.join("gswin64c.exe"));
            if let Some(install) = program.parent().and_then(Path::parent) {
                for entry in ["Resource/Init", "lib", "iccprofiles"] {
                    let directory = install.join(entry);
                    if directory.is_dir() {
                        command.arg(format!("-I{}", cleanup_display_path(&directory)));
                    }
                }
            }
            let (retry_exit, retry_log) = convert(command, input, workdir, cancel)?;
            if retry_exit.success() {
                return Ok(());
            }
            if !loader_failed(retry_exit) {
                return Err(process_error(retry_exit, &retry_log));
            }
            return Err(startup_error(retry_exit));
        }
        return Err(startup_error(exit));
    }
    Err(process_error(exit, &log))
}

#[cfg(windows)]
fn loader_failed(exit: ExitStatus) -> bool {
    matches!(
        exit.code().map(|code| code as u32),
        Some(0xC0000022 | 0xC0000135 | 0xC0000142)
    )
}

#[cfg(windows)]
fn startup_error(exit: ExitStatus) -> String {
    format!("Ghostscript 无法启动 ({exit})。请检查执行权限及匹配的 Visual C++ 运行库，或选择完整安装的 64 位 Ghostscript。")
}

#[cfg(all(windows, target_arch = "x86_64"))]
fn stage_x64_runtime(program: &Path, cancel: &AtomicBool) -> Result<Stage, String> {
    let bin = program.parent().ok_or("Ghostscript 安装路径无效")?;
    let onnx = crate::platform::onnx_runtime::runtime_path()?;
    let bundled = onnx.parent().ok_or("随附运行库目录不可用")?;
    let stage = Stage::new(&std::env::temp_dir())?;
    // Use the chosen installation's executable and engine. App-local CRTs
    // let Windows load the child even when its system CRTs are unreadable.
    for (source, name) in [
        (program.to_path_buf(), "gswin64c.exe"),
        (bin.join("gsdll64.dll"), "gsdll64.dll"),
        (bundled.join("vcruntime140.dll"), "vcruntime140.dll"),
        (bundled.join("vcruntime140_1.dll"), "vcruntime140_1.dll"),
        (bundled.join("msvcp140.dll"), "msvcp140.dll"),
    ] {
        check(cancel)?;
        let source = regular(&source.to_string_lossy(), 128 * 1024 * 1024)
            .map_err(|error| format!("{name}: {error}"))?;
        let target = File::create_new(stage.path.join(name)).map_err(|error| error.to_string())?;
        copy_bounded(
            File::open(source).map_err(|error| error.to_string())?,
            target,
            128 * 1024 * 1024,
            cancel,
        )?;
    }
    Ok(stage)
}

#[cfg(all(test, windows, target_arch = "x86_64"))]
#[test]
#[ignore = "Requires a standard user who cannot load the system CRT and a complete x64 Ghostscript installation"]
fn ghostscript_recovers_from_loader_denial() {
    use windows::Win32::System::Diagnostics::Debug::{
        GetErrorMode, SetErrorMode, SEM_FAILCRITICALERRORS, THREAD_ERROR_MODE,
    };

    unsafe { SetErrorMode(THREAD_ERROR_MODE(GetErrorMode()) | SEM_FAILCRITICALERRORS) };
    let program = PathBuf::from(std::env::var_os("TOOLKNIT_EXPANDED_GS").unwrap());
    let input = PathBuf::from(std::env::var_os("TOOLKNIT_EXPANDED_GS_INPUT").unwrap());
    let stage = Stage::new(&std::env::temp_dir()).unwrap();
    let workdir = &stage.path;
    let cancel = AtomicBool::new(false);
    let (exit, _) = convert(Command::new(&program), &input, workdir, &cancel).unwrap();
    assert_eq!(exit.code().map(|code| code as u32), Some(0xC0000022));
    assert!(!workdir.join("output.pdf").exists());
    outline(&program, &input, workdir, &cancel).unwrap();
    let pdf = fs::read(workdir.join("output.pdf")).unwrap();
    assert!(pdf.starts_with(b"%PDF-") && pdf.len() > 500);
    if let Some(output) = std::env::var_os("TOOLKNIT_EXPANDED_GS_OUTPUT") {
        File::create_new(output).unwrap().write_all(&pdf).unwrap();
    }
}
