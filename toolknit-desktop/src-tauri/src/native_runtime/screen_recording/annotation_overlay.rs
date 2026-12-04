use super::{
    visuals::{Point, Surface},
    Annotation,
};
use std::{mem::size_of, sync::OnceLock};
use windows::{
    core::w,
    Win32::{
        Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM},
        Graphics::Gdi::*,
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::*,
    },
};

pub(super) type Shape = (Annotation, Point, Point);

#[derive(PartialEq)]
pub(super) struct Frame {
    pub(super) origin: Point,
    pub(super) size: (u32, u32),
    pub(super) shapes: Vec<Shape>,
}

pub(super) struct Overlay {
    window: HWND,
    frame: Option<Frame>,
}

unsafe extern "system" fn overlay_proc(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    DefWindowProcW(window, message, wparam, lparam)
}

impl Overlay {
    pub(super) fn create() -> Result<Self, String> {
        const CLASS: windows::core::PCWSTR = w!("ToolKnit.RecordingAnnotations");
        static REGISTERED: OnceLock<Result<(), String>> = OnceLock::new();
        let instance = HINSTANCE(
            unsafe { GetModuleHandleW(None) }
                .map_err(|e| e.to_string())?
                .0,
        );
        REGISTERED
            .get_or_init(|| {
                let class = WNDCLASSW {
                    lpfnWndProc: Some(overlay_proc),
                    hInstance: instance,
                    lpszClassName: CLASS,
                    ..Default::default()
                };
                if unsafe { RegisterClassW(&class) } == 0 {
                    return Err(windows::core::Error::from_win32().to_string());
                }
                Ok(())
            })
            .clone()?;
        let window = unsafe {
            CreateWindowExW(
                WS_EX_LAYERED
                    | WS_EX_TRANSPARENT
                    | WS_EX_NOACTIVATE
                    | WS_EX_TOOLWINDOW
                    | WS_EX_TOPMOST,
                CLASS,
                w!("ToolKnit Recording Annotations"),
                WS_POPUP,
                0,
                0,
                1,
                1,
                HWND::default(),
                None,
                instance,
                None,
            )
        };
        if window.0 == 0 {
            return Err(windows::core::Error::from_win32().to_string());
        }
        Ok(Self {
            window,
            frame: None,
        })
    }

    pub(super) fn update(&mut self, frame: Option<Frame>) -> Result<(), String> {
        // The capture worker owns this window and processes its messages.
        unsafe {
            let mut message = MSG::default();
            while PeekMessageW(&mut message, self.window, 0, 0, PM_REMOVE).as_bool() {
                DispatchMessageW(&message);
            }
        }
        if self.frame == frame {
            return Ok(());
        }
        if let Some(frame) = &frame {
            paint(self.window, frame)?;
            // Showing a window without activation can leave it behind other topmost windows.
            unsafe {
                SetWindowPos(
                    self.window,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                )
            }
            .map_err(|error| error.to_string())?;
        } else {
            let _ = unsafe { ShowWindow(self.window, SW_HIDE) };
        }
        self.frame = frame;
        Ok(())
    }
}

impl Drop for Overlay {
    fn drop(&mut self) {
        let _ = unsafe { DestroyWindow(self.window) };
    }
}

struct Bitmap {
    dc: HDC,
    handle: HBITMAP,
    previous: HGDIOBJ,
}

impl Drop for Bitmap {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.previous);
            let _ = DeleteObject(self.handle);
            let _ = DeleteDC(self.dc);
        }
    }
}

fn paint(window: HWND, frame: &Frame) -> Result<(), String> {
    // Only rasterize the portion of the screen occupied by the annotations.
    let (width, height) = frame.size;
    let size = SIZE {
        cx: width as i32,
        cy: height as i32,
    };
    let position = POINT {
        x: frame.origin.0,
        y: frame.origin.1,
    };
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: size.cx,
            biHeight: size.cy,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    unsafe {
        let dc = CreateCompatibleDC(HDC::default());
        if dc.0 == 0 {
            return Err(windows::core::Error::from_win32().to_string());
        }
        let mut bits = std::ptr::null_mut();
        let handle = match CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, None, 0) {
            Ok(handle) => handle,
            Err(error) => {
                let _ = DeleteDC(dc);
                return Err(error.to_string());
            }
        };
        let bitmap = Bitmap {
            dc,
            handle,
            previous: SelectObject(dc, handle),
        };
        if bits.is_null() {
            return Err("Unable to map the annotation bitmap".into());
        }
        let pixels =
            std::slice::from_raw_parts_mut(bits.cast::<u8>(), width as usize * height as usize * 4);
        pixels.fill(0);
        let mut surface = Surface::new(pixels, frame.size);
        for &(kind, from, to) in &frame.shapes {
            surface.stroke(kind, from, to);
        }
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            SourceConstantAlpha: 255,
            AlphaFormat: AC_SRC_ALPHA as u8,
            ..Default::default()
        };
        UpdateLayeredWindow(
            window,
            HDC::default(),
            Some(&position),
            Some(&size),
            bitmap.dc,
            Some(&POINT::default()),
            COLORREF(0),
            Some(&blend),
            ULW_ALPHA,
        )
        .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Graphics::Dwm::DwmFlush;

    #[test]
    #[ignore = "requires an interactive Windows desktop"]
    fn preview_pixels_appear_over_a_topmost_window_without_activation() {
        let mut overlay = Overlay::create().unwrap();
        let backdrop = unsafe {
            CreateWindowExW(
                WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                w!("STATIC"),
                w!("ToolKnit annotation test backdrop"),
                WS_POPUP | WINDOW_STYLE(6),
                72,
                72,
                180,
                120,
                None,
                None,
                None,
                None,
            )
        };
        let backdrop = Overlay {
            window: backdrop,
            frame: None,
        };
        assert_ne!(backdrop.window.0, 0);
        unsafe {
            ShowWindow(backdrop.window, SW_SHOWNOACTIVATE);
            let _ = UpdateWindow(backdrop.window);
        }
        let foreground = unsafe { GetForegroundWindow() };
        overlay
            .update(Some(Frame {
                origin: (72, 72),
                size: (180, 120),
                shapes: vec![(Annotation::Rectangle, (12, 12), (150, 90))],
            }))
            .unwrap();
        assert!(unsafe { IsWindowVisible(overlay.window) }.as_bool());
        assert_eq!(unsafe { GetForegroundWindow() }, foreground);
        let style = unsafe { GetWindowLongW(overlay.window, GWL_EXSTYLE) } as u32;
        assert_ne!(style & WS_EX_TRANSPARENT.0, 0);

        unsafe {
            DwmFlush().unwrap();
            let desktop = GetDC(None);
            let outline = GetPixel(desktop, 100, 84);
            let interior = GetPixel(desktop, 100, 115);
            ReleaseDC(None, desktop);
            assert_eq!(
                outline,
                COLORREF(0x20caff),
                "the outline must appear over the topmost backdrop"
            );
            assert_ne!(
                outline, interior,
                "the rectangle interior must remain clear"
            );
        }
        overlay.update(None).unwrap();
        assert!(!unsafe { IsWindowVisible(overlay.window) }.as_bool());
    }
}
