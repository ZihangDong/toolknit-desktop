use super::visuals::Point;
use std::{
    cell::OnceCell,
    sync::{mpsc, Arc, Mutex},
    thread::{self, JoinHandle},
};
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM},
    System::{LibraryLoader::GetModuleHandleW, Threading::GetCurrentThreadId},
    UI::WindowsAndMessaging::*,
};

#[derive(Clone, Copy, PartialEq)]
pub(super) struct DrawingArea {
    pub origin: Point,
    pub size: (u32, u32),
    pub target: Option<HWND>,
    pub toolbar: HWND,
    pub eraser: bool,
}

impl DrawingArea {
    fn contains(self, point: POINT) -> bool {
        let x = point.x - self.origin.0;
        let y = point.y - self.origin.1;
        x >= 0 && y >= 0 && (x as u32) < self.size.0 && (y as u32) < self.size.1
    }

    fn local_point(self, point: POINT) -> Point {
        let local = (point.x - self.origin.0, point.y - self.origin.1);
        if self.eraser {
            return local;
        }
        (
            local.0.clamp(0, self.size.0 as i32 - 1),
            local.1.clamp(0, self.size.1 as i32 - 1),
        )
    }
}

pub(super) type Drag = (Point, Point);

#[derive(Default)]
struct State {
    area: Option<DrawingArea>,
    owns_button: bool,
    draft: Option<Drag>,
    eraser_dragged: bool,
    finished: Vec<Drag>,
}

impl State {
    fn erase_to(&mut self, end: Point) {
        let Some((_, previous)) = &mut self.draft else {
            return;
        };
        let distance = previous.0.abs_diff(end.0).max(previous.1.abs_diff(end.1));
        if distance > 0 && (self.eraser_dragged || distance > 5) {
            self.eraser_dragged = true;
            self.finished.push((*previous, end));
            *previous = end;
        }
    }
}

thread_local! {
    static INPUT: OnceCell<Arc<Mutex<State>>> = const { OnceCell::new() };
}

pub(super) struct Input {
    state: Arc<Mutex<State>>,
    thread_id: u32,
    thread: Option<JoinHandle<()>>,
}

impl Input {
    pub(super) fn start() -> Result<Self, String> {
        let state = Arc::new(Mutex::new(State::default()));
        let input = state.clone();
        let (ready, started) = mpsc::sync_channel(1);
        let thread = thread::Builder::new()
            .name("recording-annotation-input".into())
            .spawn(move || unsafe {
                INPUT.with(|slot| {
                    let _ = slot.set(input);
                });
                let mut message = MSG::default();
                // Create the thread's message queue before publishing its ID.
                let _ = PeekMessageW(&mut message, None, 0, 0, PM_NOREMOVE);
                let hook = GetModuleHandleW(None)
                    .and_then(|module| SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), module, 0));
                match hook {
                    Ok(hook) => {
                        if ready.send(Ok(GetCurrentThreadId())).is_ok() {
                            // The hook receives sent messages while GetMessage waits. Keep
                            // encoding and window painting off this input thread.
                            while GetMessageW(&mut message, None, 0, 0).0 > 0 {
                                DispatchMessageW(&message);
                            }
                        }
                        let _ = UnhookWindowsHookEx(hook);
                    }
                    Err(error) => {
                        let _ = ready.send(Err(error.to_string()));
                    }
                }
            })
            .map_err(|error| error.to_string())?;
        let thread_id = started.recv().map_err(|error| error.to_string())??;
        Ok(Self {
            state,
            thread_id,
            thread: Some(thread),
        })
    }

    pub(super) fn sample(
        &self,
        area: Option<DrawingArea>,
        cancel: bool,
    ) -> (Option<Drag>, Vec<Drag>) {
        let mut state = self.state.lock().unwrap();
        if cancel || state.area != area {
            state.draft = None;
            state.finished.clear();
        }
        state.area = area;
        if let (Some(area), Some((_, end))) = (area.filter(|area| !area.eraser), &mut state.draft) {
            let mut cursor = POINT::default();
            if unsafe { GetCursorPos(&mut cursor) }.is_ok() {
                *end = area.local_point(cursor);
            }
        }
        (state.draft, std::mem::take(&mut state.finished))
    }
}

impl Drop for Input {
    fn drop(&mut self) {
        let _ = unsafe { PostThreadMessageW(self.thread_id, WM_QUIT, WPARAM(0), LPARAM(0)) };
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

unsafe extern "system" fn mouse_proc(code: i32, message: WPARAM, data: LPARAM) -> LRESULT {
    let kind = message.0 as u32;
    if code == HC_ACTION as i32 && matches!(kind, WM_LBUTTONDOWN | WM_LBUTTONUP | WM_MOUSEMOVE) {
        let point = (*(data.0 as *const MSLLHOOKSTRUCT)).pt;
        let consumed = INPUT.with(|slot| {
            let input = slot.get().unwrap();
            if kind == WM_LBUTTONDOWN {
                let Some(area) = input
                    .lock()
                    .unwrap()
                    .area
                    .filter(|area| area.contains(point))
                else {
                    return false;
                };
                // Hit-test the real windows through the click-through preview.
                let hit = GetAncestor(WindowFromPoint(point), GA_ROOT);
                if (area.toolbar.0 != 0 && hit == area.toolbar)
                    || area.target.is_some_and(|target| hit != target)
                {
                    return false;
                }
                let mut state = input.lock().unwrap();
                if state.area != Some(area) {
                    return false;
                }
                let start = area.local_point(point);
                state.owns_button = true;
                state.draft = Some((start, start));
                state.eraser_dragged = false;
                return true;
            }
            let mut state = input.lock().unwrap();
            if !state.owns_button {
                return false;
            }
            if kind == WM_MOUSEMOVE {
                if let Some(area) = state.area.filter(|area| area.eraser) {
                    state.erase_to(area.local_point(point));
                }
                return false;
            }
            state.owns_button = false;
            if let (Some(area), Some((start, _))) = (state.area, state.draft) {
                let end = area.local_point(point);
                if area.eraser {
                    state.erase_to(end);
                    if !state.eraser_dragged && area.contains(point) {
                        state.finished.push((end, end));
                    }
                } else {
                    state.finished.push((start, end));
                }
            }
            state.draft = None;
            true
        });
        if consumed {
            return LRESULT(1);
        }
    }
    CallNextHookEx(None, code, message, data)
}
