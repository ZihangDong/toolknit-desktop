pub fn install<R: tauri::Runtime>(webview: &tauri::Webview<R>) {
    if webview.label() != "main" {
        return;
    }
    if webview.eval(include_str!("qa-devtools.js")).is_err() {
        log::warn!("error_id=TK-CORE-005 stage=qa-devtools-install reason=webview-eval-failed");
    }
}
