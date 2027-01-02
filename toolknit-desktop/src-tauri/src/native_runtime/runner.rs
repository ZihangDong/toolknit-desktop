use super::office;
use super::*;
use std::sync::{
    atomic::{AtomicBool, AtomicU32, AtomicU8, Ordering},
    Mutex,
};
use tokio::sync::oneshot;

static NEXT_TRAY_QUIT: AtomicU32 = AtomicU32::new(1);
static PENDING_TRAY_QUIT: Mutex<Option<QuitSaveRequest>> = Mutex::new(None);
static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(true);

#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub(super) enum ExitIntent {
    Quit = 1,
    #[cfg(any(all(windows, target_arch = "x86_64"), test))]
    Update,
    #[cfg(any(windows, test))]
    Uninstall,
}

struct ExitGate(AtomicU8);

impl ExitGate {
    const fn new() -> Self {
        Self(AtomicU8::new(0))
    }

    fn is_idle(&self) -> bool {
        self.0.load(Ordering::SeqCst) == 0
    }

    fn try_begin(&self, intent: ExitIntent) -> bool {
        self.0
            .compare_exchange(0, intent as u8, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    }

    fn owns(&self, intent: ExitIntent) -> bool {
        self.0.load(Ordering::SeqCst) == intent as u8
    }

    fn end(&self, intent: ExitIntent) {
        let _ = self
            .0
            .compare_exchange(intent as u8, 0, Ordering::SeqCst, Ordering::SeqCst);
    }
}

static EXIT_GATE: ExitGate = ExitGate::new();

#[cfg(windows)]
pub(super) fn exit_pending() -> bool {
    !EXIT_GATE.is_idle()
}

pub(super) fn begin_exit(intent: ExitIntent) -> bool {
    EXIT_GATE.try_begin(intent)
}

pub(super) fn owns_exit(intent: ExitIntent) -> bool {
    EXIT_GATE.owns(intent)
}

pub(super) fn end_exit(intent: ExitIntent) {
    EXIT_GATE.end(intent);
}

#[cfg(test)]
mod exit_tests {
    use super::{ExitGate, ExitIntent};

    #[test]
    fn quit_update_and_uninstall_reserve_exit_exclusively() {
        let gate = ExitGate::new();
        let intents = [ExitIntent::Quit, ExitIntent::Update, ExitIntent::Uninstall];
        for first in intents {
            assert!(gate.try_begin(first));
            for competing in intents {
                assert!(!gate.try_begin(competing));
                if first != competing {
                    gate.end(competing);
                    assert!(gate.owns(first));
                }
            }
            gate.end(first);
            assert!(gate.is_idle());
        }
    }
}

#[tauri::command]
fn app_set_close_to_tray(window: tauri::WebviewWindow, enabled: bool) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err("window:main-only");
    }
    CLOSE_TO_TRAY.store(enabled, Ordering::SeqCst);
    Ok(())
}

struct QuitSaveRequest {
    id: u32,
    reply: oneshot::Sender<QuitSaveResult>,
}

enum QuitSaveResult {
    Saved,
    Failed,
    ActiveTasks,
}
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(all(windows, target_arch = "x86_64"))]
    if let Some(code) = app_update::dispatch() {
        std::process::exit(code);
    }
    #[cfg(windows)]
    if let Some(code) = super::uninstall::dispatch() {
        std::process::exit(code);
    }
    #[cfg(windows)]
    if let Some(code) = screen_recording::dispatch_encoder_preflight() {
        std::process::exit(code);
    }
    #[cfg(windows)]
    if let Some(code) = file_search::dispatch_accelerator() {
        std::process::exit(code);
    }
    #[cfg(windows)]
    if !super::webview2_startup::check() {
        return;
    }
    #[cfg(all(windows, target_arch = "x86_64"))]
    app_update::maintain_staging();
    system_cleanup::await_previous_instance_for_elevated_relaunch();
    let mut context = tauri::generate_context!();
    // Keep desktop app data, local data (including WebView2), and logs under
    // the same ToolKnit data root. The bundle identifier remains the
    // installation identity, but no longer selects these paths.
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    if std::env::var_os("TOOLKNIT_QA_APP_DATA_DIR").is_none() {
        let root = dirs::data_dir()
            .expect("Cannot find roaming AppData folder")
            .join("ToolKnit");
        context.config_mut().app.app_directories_override =
            Some(tauri::utils::config::AppDirectoriesOverride::Root(root));
    }
    #[cfg(feature = "qa-devtools")]
    if let Some(directory) =
        qa_app_data_dir_from_env().expect("invalid QA temporary data directory")
    {
        // Set this before Builder creates any WebViews or plugins. Both
        // app.path() and Tauri's default WebView profile follow this root.
        context.config_mut().app.app_directories_override = Some(
            tauri::utils::config::AppDirectoriesOverride::Root(directory),
        );
        let debug_port = std::env::var("TOOLKNIT_QA_DEBUG_PORT").ok().map(|value| {
            value
                .parse::<u16>()
                .ok()
                .filter(|port| *port >= 1024)
                .expect("QA debug port must be between 1024 and 65535")
        });
        for window in &mut context.config_mut().app.windows {
            window.data_directory = None;
            if window.label == "main" {
                if let Some(port) = debug_port {
                    let args = window
                        .additional_browser_args
                        .get_or_insert_with(String::new);
                    args.push_str(&format!(" --remote-debugging-port={port} --remote-debugging-address=127.0.0.1 --enable-precise-memory-info"));
                }
            }
        }
    }
    if is_autostart_launch(std::env::args()) {
        for window in &mut context.config_mut().app.windows {
            if window.label == "main" {
                window.visible = false;
            }
        }
    }
    tauri::Builder::default()
        .on_page_load(|_webview, _payload| {
            #[cfg(all(feature = "qa-devtools", not(windows)))]
            if _payload.event() == tauri::webview::PageLoadEvent::Finished {
                crate::platform::qa_devtools::install(&_webview);
            }
        })
        .manage(WindowCornerRadiusState::default())
        .manage(AutostartState::default())
        .manage(ScreenPickerShortcutState::default())
        .manage(workbench::FolderState::default())
        .manage(workbench::LauncherState::default())
        .manage(quick_screenshot::ScreenshotState::default())
        .manage(screen_recording::RecordingState::default())
        .manage(screen_recording::hotkeys::HotkeyState::default())
        .manage(screen_recording::toolbar::ToolbarState::default())
        .manage(file_search::FileSearchState::default())
        .manage(platform::auxiliary_windows::Registry::default())
        .manage(local_translation::TranslationState::default())
        .manage(local_ocr::OcrState::default())
        .manage(disk_space::DiskSpaceState::default())
        .manage(crate::clipboard_history::ClipboardHistoryState::default())
        .manage(onnx_segmenter::MattingState::default())
        .manage(TeleprompterRecognitionState::default())
        .manage(MeetingRecognitionState::default())
        .invoke_handler(tauri::generate_handler![
            app_update::app_update_check,
            app_update::app_update_download,
            app_update::app_update_apply,
            app_update::app_update_set_silent,
            app_set_close_to_tray,
            uninstall_task_choice,
            complete_uninstall_tasks,
            uninstall_task_status,
            complete_tray_quit,
            record_tool_failure,
            developer::get_f12_devtools,
            developer::set_f12_devtools,
            developer::run_desktop_diagnostics,
            developer::desktop_incident_report,
            capture_diagnostics::capture_operation_report,
            developer::open_diagnostics_logs,
            workbench::document_content_index,
            workbench::folder_automation,
            workbench::launcher_settings,
            shortcuts::shortcut_registration_status,
            shortcuts::set_global_shortcuts_enabled,
            shortcuts::check_global_shortcut,
            shortcuts::shortcut_scopes,
            shortcuts::set_shortcut_scope,
            shortcuts::trigger_local_shortcut,
            batch_rename::batch_rename_files,
            batch_rename::recover_batch_rename,
            batch_rename::undo_batch_rename,
            quick_screenshot::quick_screenshot,
            quick_screenshot::quick_screenshot_image,
            screen_recording::screen_recording,
            screen_recording::hotkeys::screen_recording_hotkey,
            screen_recording::toolbar::screen_recording_toolbar,
            file_search::file_search,
            local_translation::local_translation,
            local_ocr::runtime::local_ocr,
            disk_space::disk_space,
            system_settings::system_settings,
            taskbar_appearance::advanced::advanced_taskbar,
            system_settings::brightness::system_brightness,
            crate::clipboard_history::clipboard_history,
            crate::clipboard_history::copy_sensitive_text,
            open_url,
            ai_provider::request_private_ai_completion,
            ai_provider::list_ai_provider_models,
            ai_provider::cancel_private_ai_completion,
            store_ai_api_key,
            load_ai_api_key,
            clear_ai_api_key,
            set_window_corner_radius,
            hide_main_window,
            get_documents_dir,
            get_download_dir,
            get_install_lang,
            get_install_config,
            get_output_root,
            get_default_output_root,
            set_output_root,
            list_custom_fonts,
            import_custom_font,
            reset_custom_font,
            import_custom_background,
            clear_custom_background,
            log_custom_background_event,
            get_custom_background_media_url,
            check_transcription_engine,
            start_teleprompter_recognition,
            transcribe_teleprompter_audio,
            stop_teleprompter_recognition,
            onnx_segmenter::list_matting_models,
            onnx_segmenter::set_current_matting_model,
            onnx_segmenter::download_matting_model,
            onnx_segmenter::cancel_matting_model_download,
            onnx_segmenter::delete_matting_model,
            onnx_segmenter::segment_image,
            onnx_segmenter::cancel_matting_segmentation,
            onnx_segmenter::discard_matting_preview,
            onnx_segmenter::export_segmented_image,
            list_transcription_models,
            set_current_transcription_model,
            delete_transcription_model,
            download_transcription_model,
            transcribe_media,
            transcribe_meeting_media,
            cancel_meeting_transcription,
            start_meeting_recognition,
            transcribe_meeting_segment,
            stop_meeting_recognition,
            convert_audio_batch,
            prepare_conversion,
            cancel_convert,
            release_conversion,
            cancel_video_preview,
            office::open_path,
            office::open_recycle_bin,
            office::reveal_in_folder,
            read_file_bytes,
            read_file_bytes_limited,
            read_file_binary_limited,
            prepare_icon_source_image,
            write_file_bytes,
            write_unique_file_bytes,
            write_unique_file_binary,
            write_unique_file_pair,
            export_markdown_bundle,
            write_file_chunk,
            begin_icon_archive_write,
            append_icon_archive_chunk,
            finalize_icon_archive_write,
            discard_icon_archive_write,
            begin_pdf_enhance_write,
            append_pdf_enhance_chunk,
            finalize_pdf_enhance_write,
            discard_pdf_enhance_write,
            exists_path,
            get_file_size,
            get_hardware_overview,
            pdf_capacity::get_pdf_capacity_resources,
            pdf_capacity::record_pdf_capacity_event,
            get_cpu_memory_info,
            get_cpu_memory_live_stats,
            get_gpu_display_info,
            get_mainboard_firmware_info,
            get_storage_health_info,
            get_network_devices_info,
            get_power_sensors_info,
            scan_large_files,
            system_runtime::duplicate_files::scan_duplicate_files,
            system_runtime::duplicate_files::cancel_duplicate_file_scan,
            system_runtime::duplicate_files::get_duplicate_file_progress,
            system_runtime::duplicate_files::recycle_duplicate_files,
            cancel_large_file_scan,
            get_cleanup_drive_space,
            move_files_to_recycle_bin,
            encrypt_pdf,
            decrypt_pdf,
            compress_pdf,
            begin_pdf_compress_write,
            append_pdf_compress_chunk,
            append_pdf_compress_chunk_binary,
            finalize_pdf_compress_write,
            discard_pdf_compress_write,
            begin_pdf_to_word_write,
            append_pdf_to_word_chunk,
            append_pdf_to_word_chunk_binary,
            finalize_pdf_to_word_write,
            discard_pdf_to_word_write,
            open_pdf_to_word_result,
            trim_audio,
            probe_video,
            render_video_preview_frame,
            render_video_preview_clip,
            extract_audio,
            extract_video_frame,
            extract_video_gif,
            check_ffmpeg,
            get_ffmpeg_runtime_status,
            download_ffmpeg_runtime,
            delete_ffmpeg_runtime,
            get_libreoffice_runtime_status,
            is_libreoffice_runtime_available,
            download_libreoffice_runtime,
            delete_libreoffice_runtime,
            cancel_dependency_downloads,
            convert_image_batch,
            conversion_history::inspect_conversion_sources,
            compress_image_batch,
            crop_image,
            expanded_tools::expanded_execute,
            expanded_tools::expanded_cancel,
            expanded_tools::expanded_voices,
            export_replaced_image,
            hash_file,
            cancel_tool_operation,
            encrypt_tkaes_file,
            decrypt_tkaes_file,
            rsa_legacy_windows::rsa_legacy_operation,
            inspect_image_stitch_inputs,
            document_scan::scan_discover,
            document_scan::scan_connect,
            document_scan::scan_start,
            document_scan::scan_cancel,
            document_scan::scan_folder,
            document_scan::scan_conflicts,
            document_scan::scan_write,
            document_scan::scan_open,
            inspect_image_pdf_input,
            open_image_pdf_result,
            read_image_pdf_page,
            create_image_stitch_pdf_session,
            write_image_stitch_pdf_page,
            discard_image_stitch_pdf_session,
            stitch_images,
            create_pdf_to_image_session,
            read_pdf_to_image_source,
            write_pdf_to_image_page,
            write_pdf_to_image_page_json,
            discard_pdf_to_image_session,
            cancel_pdf_to_image,
            export_pdf_to_images,
            office::convert_ppt_to_pdf,
            office::discard_ppt_to_image_preview,
            office::convert_excel_to_pdf,
            office::convert_word_to_pdf,
            office::inspect_word_zip,
            office::inspect_word_history,
            office::cancel_word_to_pdf,
            convert_video_batch,
            set_tray_lang,
            get_autostart,
            set_autostart,
            screen_picker_bounds,
            screen_color_sample,
            open_screen_color_picker,
            close_screen_color_picker,
            get_screen_picker_shortcut,
            set_screen_picker_shortcut,
            system_cleanup::system_cleanup_is_admin,
            system_cleanup::system_cleanup_relaunch_as_admin,
            system_cleanup::system_cleanup_scan,
            system_cleanup::system_cleanup_run,
        ])
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("navigation-guard")
                .on_navigation(|_webview, url| allow_webview_navigation(url))
                .build(),
        )
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if !is_autostart_launch(argv) {
                show_main_window(app);
            }
        }))
        .on_window_event(|window, event| {
            if window.label() == "main"
                && matches!(
                    event,
                    tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. }
                )
            {
                if let Some(webview_window) = window.app_handle().get_webview_window(window.label())
                {
                    schedule_native_window_corner_radius_reapply(webview_window);
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                match window.label() {
                    // The main window intentionally follows the conventional
                    // close-to-tray behavior used by ToolKnit.
                    "main" => {
                        api.prevent_close();
                        if CLOSE_TO_TRAY.load(Ordering::SeqCst) {
                            if platform::window_visibility::hide_on_main_thread(window).is_err() {
                                log::warn!("error_id=TK-CORE-003 stage=main-window-hide reason=window-operation-failed");
                            }
                        } else {
                            request_tray_quit(window.app_handle());
                        }
                    }
                    // The picker minimizes the main window while it is active.
                    // A system close request (Alt+F4, taskbar command, etc.)
                    // must restore the application instead of leaving both
                    // windows hidden.
                    "color-picker-overlay" => {
                        api.prevent_close();
                        let _ = window.hide();
                        show_main_window(window.app_handle());
                    }
                    // Do not globally suppress close behavior for future
                    // auxiliary windows. They should retain their own normal
                    // lifecycle unless they opt into one explicitly.
                    _ => {}
                }
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                quick_screenshot::closed(window.app_handle(), window.label());
            }
        })
        .setup(|app| {
            #[cfg(feature = "qa-devtools")]
            if app.config().app.app_directories_override.is_some() {
                let _ = QA_APP_DATA_DIR.set(app.path().app_data_dir()?);
            }
            cleanup_image_stitch_pdf_sessions();
            cleanup_pdf_to_image_sessions();
            app.handle().plugin(
                tauri_plugin_log::Builder::default()
                    .level(log::LevelFilter::Info)
                    .timezone_strategy(tauri_plugin_log::TimezoneStrategy::UseUtc)
                    .max_file_size(2 * 1024 * 1024)
                    .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(4))
                    .build(),
            )?;
            log::info!(target: "toolknit::session", "event=session-start stage=setup session={}-{} version={} platform={} architecture={} timezone=UTC",
                std::process::id(), core_runtime::incidents::now_ms(), env!("CARGO_PKG_VERSION"),
                std::env::consts::OS, std::env::consts::ARCH);
            let previous_panic_hook = std::panic::take_hook();
            std::panic::set_hook(Box::new(move |information| {
                // Panic payloads may contain document text, URLs or credentials.
                log::error!(target: "toolknit::runtime", "error_id=TK-CORE-001 stage=native-panic reason=panic-payload-redacted");
                previous_panic_hook(information);
            }));

            // 系统托盘
            let lang = read_initial_lang();
            let menu = build_tray_menu(app.handle(), &lang)?;

            let _tray = tauri::tray::TrayIconBuilder::with_id("main-tray")
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        show_main_window(app);
                    }
                    "quit" => {
                        request_tray_quit(app);
                    }
                    "clipboard-toggle" => crate::clipboard_history::tray_toggle(app),
                    "screen-recording-stop" => screen_recording::request_stop(app),
                    "autostart-toggle" => toggle_autostart_tray(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let tauri::tray::TrayIconEvent::Click {
                        button,
                        button_state,
                        ..
                    } = event
                    {
                        if button == tauri::tray::MouseButton::Left
                            && button_state == tauri::tray::MouseButtonState::Up
                        {
                            show_main_window(tray.app_handle());
                        }
                    }
                })
                .build(app)?;

            crate::clipboard_history::bootstrap(app.handle());

            // 同步置顶状态到托盘菜单（可选）
            if let Some(window) = app.get_webview_window("main") {
                #[cfg(windows)]
                super::uninstall::install(&window);
                #[cfg(windows)]
                developer::install_f12_shortcut(&window);
                #[cfg(debug_assertions)]
                if app
                    .config()
                    .app
                    .windows
                    .iter()
                    .any(|config| config.label == "main" && config.devtools == Some(true))
                {
                    window.open_devtools();
                }
                if fit_main_window_to_work_area(&window).is_err() {
                    log::warn!("error_id=TK-CORE-003 stage=main-window-fit reason=window-operation-failed");
                }
                let _ = window.set_always_on_top(false);
                if is_autostart_launch(std::env::args()) {
                    let _ = window.hide();
                }
            }

            initialize_screen_picker_shortcut(app.handle());

            quick_screenshot::initialize(app.handle());
            file_search::initialize(app.handle());
            workbench::bootstrap(app.handle());
            screen_recording::initialize_interruptions(app.handle());
            #[cfg(windows)]
            screen_recording::toolbar::register_capture_group(app.handle());
            screen_recording::hotkeys::initialize(app.handle());
            Ok(())
        })
        .build(context)
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                system_settings::shutdown();
                taskbar_appearance::advanced::shutdown();
                file_search::shutdown(app);
                workbench::shutdown(app);
                local_translation::shutdown(app);
                local_ocr::shutdown(app);
                disk_space::shutdown(app);
            }
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
                if screen_recording::on_exit_requested(app, &api, code) {
                    return;
                }
                crate::clipboard_history::on_exit_requested(app, &api, code);
            }
        });
}

#[tauri::command]
fn uninstall_task_choice(
    window: tauri::WebviewWindow,
    labels: Vec<String>,
    quiet: bool,
    can_stop: bool,
    reply: tauri::ipc::Channel<String>,
) {
    #[cfg(windows)]
    super::uninstall::task_choice(window, labels, quiet, can_stop, reply);
    #[cfg(not(windows))]
    let _ = (window, labels, quiet, can_stop, reply);
}

#[tauri::command]
fn complete_uninstall_tasks(window: tauri::WebviewWindow, outcome: String) {
    #[cfg(windows)]
    super::uninstall::complete_tasks(window, outcome);
    #[cfg(not(windows))]
    let _ = (window, outcome);
}

#[tauri::command]
fn uninstall_task_status(window: tauri::WebviewWindow) -> (bool, bool, bool) {
    #[cfg(windows)]
    return super::uninstall::task_status(window);
    #[cfg(not(windows))]
    {
        let _ = window;
        (false, false, false)
    }
}

fn take_quit_save_request(request_id: u32) -> Option<QuitSaveRequest> {
    let mut pending = PENDING_TRAY_QUIT.lock().ok()?;
    if pending.as_ref()?.id != request_id {
        return None;
    }
    pending.take()
}

pub(super) fn request_tray_quit(app: &tauri::AppHandle) {
    if !EXIT_GATE.is_idle() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        #[cfg(all(windows, target_arch = "x86_64"))]
        if let Some(window) = app.get_webview_window("main") {
            if let Ok(true) = app_update::apply_staged_on_quit(&window).await {
                return;
            }
        }
        if begin_exit(ExitIntent::Quit) {
            quit_after_save(&app, ExitIntent::Quit).await;
        }
    });
}

#[cfg(windows)]
pub(super) fn request_uninstall_quit(app: &tauri::AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        quit_after_save(&app, ExitIntent::Uninstall).await;
    });
}

async fn quit_after_save(app: &tauri::AppHandle, intent: ExitIntent) {
    if !owns_exit(intent) {
        return;
    }
    let saved = match app.get_webview_window("main") {
        Some(window) => save_before_quit(&window, false).await,
        None => Ok(()),
    };
    if !owns_exit(intent) {
        return;
    }
    if saved.is_ok() {
        app.exit(0);
        return;
    }
    match intent {
        #[cfg(windows)]
        ExitIntent::Uninstall => super::uninstall::quit_failed(),
        _ => end_exit(intent),
    }
    log::warn!("error_id=TK-CORE-003 stage=tray-quit reason=webview-save-failed");
    show_main_window(app);
}

pub(super) async fn save_before_quit(
    window: &tauri::WebviewWindow,
    for_update: bool,
) -> Result<(), &'static str> {
    let request_id = NEXT_TRAY_QUIT.fetch_add(1, Ordering::Relaxed).max(1);
    let (reply, response) = oneshot::channel();
    {
        let mut pending = PENDING_TRAY_QUIT.lock().map_err(|_| "update:save-work")?;
        if pending.is_some() {
            return Err("update:busy");
        }
        *pending = Some(QuitSaveRequest {
            id: request_id,
            reply,
        });
    }
    // IndexedDB belongs to the main webview. Wait for its transaction before exiting.
    let script = format!(
        r#"(() => {{
            const complete = (ready, updateBlocked = false) => window.__TAURI_INTERNALS__.invoke('complete_tray_quit', {{ requestId: {request_id}, ready, updateBlocked }});
            const checkUpdate = () => {{
                if (!{for_update}) return false;
                const detail = {{ blocked: false }};
                window.dispatchEvent(new CustomEvent('toolknit:update-quit-check', {{ detail }}));
                return detail.blocked === true;
            }};
            if (checkUpdate()) {{ complete(false, true).catch(() => {{}}); return; }}
            const detail = {{ ready: true }};
            window.dispatchEvent(new CustomEvent('toolknit:tray-quit', {{ detail }}));
            Promise.resolve(detail.ready).then(ready => complete(ready === true, checkUpdate()), () => complete(false)).catch(() => {{}});
        }})()"#
    );
    if window.eval(script).is_err() {
        take_quit_save_request(request_id);
        return Err("update:save-work");
    }
    let ready = tokio::time::timeout(std::time::Duration::from_secs(10), response).await;
    take_quit_save_request(request_id);
    match ready {
        Ok(Ok(QuitSaveResult::Saved)) => Ok(()),
        Ok(Ok(QuitSaveResult::ActiveTasks)) => Err("update:active-tasks"),
        _ => Err("update:save-work"),
    }
}

#[tauri::command]
fn complete_tray_quit(
    window: tauri::WebviewWindow,
    request_id: u32,
    ready: bool,
    update_blocked: Option<bool>,
) {
    if window.label() == "main" {
        if let Some(request) = take_quit_save_request(request_id) {
            let result = match (update_blocked, ready) {
                (Some(true), _) => QuitSaveResult::ActiveTasks,
                (_, true) => QuitSaveResult::Saved,
                _ => QuitSaveResult::Failed,
            };
            let _ = request.reply.send(result);
        }
    }
}

pub(super) fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub(super) fn minimize_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.minimize();
    }
}
