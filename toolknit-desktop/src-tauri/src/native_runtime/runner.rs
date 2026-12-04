use super::office;
use super::*;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    if let Some(code)=file_search::dispatch_accelerator(){std::process::exit(code);}
    system_cleanup::await_previous_instance_for_elevated_relaunch();
    let mut context = tauri::generate_context!();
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
            complete_tray_quit,
            record_tool_failure,
            developer::get_f12_devtools,
            developer::set_f12_devtools,
            developer::run_desktop_diagnostics,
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
            cancel_convert,
            cancel_video_preview,
            office::open_path,
            office::open_recycle_bin,
            office::reveal_in_folder,
            read_file_bytes,
            read_file_bytes_limited,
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
            finalize_pdf_compress_write,
            discard_pdf_compress_write,
            begin_pdf_to_word_write,
            append_pdf_to_word_chunk,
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
            compress_image_batch,
            crop_image,
            export_replaced_image,
            hash_file,
            cancel_tool_operation,
            encrypt_tkaes_file,
            decrypt_tkaes_file,
            rsa_legacy_windows::rsa_legacy_operation,
            inspect_image_stitch_inputs,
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
                        if platform::window_visibility::hide_on_main_thread(window).is_err() {
                            log::warn!("Unable to hide main window after system close request");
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
            cleanup_image_stitch_pdf_sessions();
            cleanup_pdf_to_image_sessions();
            app.handle().plugin(
                tauri_plugin_log::Builder::default()
                    .level(log::LevelFilter::Info)
                    .build(),
            )?;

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
                if let Err(error) = fit_main_window_to_work_area(&window) {
                    log::warn!("Unable to fit main window to monitor work area: {error}");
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

fn request_tray_quit(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        app.exit(0);
        return;
    };
    // The webview owns the IndexedDB draft. Wait for its transaction before exiting.
    if let Err(error) = window.eval(
        "(() => {
            const detail = { ready: Promise.resolve(true) };
            window.dispatchEvent(new CustomEvent('toolknit:tray-quit', { detail }));
            detail.ready.then(ready => window.__TAURI_INTERNALS__.invoke('complete_tray_quit', { ready }));
        })()",
    ) {
        log::warn!("Unable to request tray exit: {error}");
        show_main_window(app);
    }
}

#[tauri::command]
fn complete_tray_quit(window: tauri::WebviewWindow, ready: bool) {
    if window.label() != "main" {
        return;
    }
    if ready {
        window.app_handle().exit(0);
    } else {
        show_main_window(window.app_handle());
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
