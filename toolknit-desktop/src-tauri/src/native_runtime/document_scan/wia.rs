use super::*;
use std::{ptr, slice};
use windows::core::PCWSTR;

#[repr(C)]
struct Request {
    feeder: i32,
    duplex: i32,
    dpi: i32,
    color: i32,
    paper: i32,
    limit: i32,
}

type Context = *mut std::ffi::c_void;

// The bridge owns the borrow until tk_wia returns. Do not retain it in a callback.
unsafe fn with_session<T>(ctx: Context, callback: impl FnOnce(&mut Session) -> T) -> T {
    let state = &*ctx.cast::<Mutex<Session>>();
    callback(&mut state.lock().unwrap())
}
extern "C" {
    fn tk_wia(
        ctx: *mut std::ffi::c_void,
        id: *const u16,
        request: *const Request,
        device: unsafe extern "C" fn(Context, *const u16, *const u16, *const u16),
        options: unsafe extern "C" fn(
            Context,
            i32,
            i32,
            *const i32,
            usize,
            *const i32,
            usize,
            *const i32,
            usize,
        ),
        page: unsafe extern "C" fn(Context, *const u8, usize) -> i32,
    ) -> i32;
}

unsafe extern "C" fn device(ctx: Context, id: *const u16, name: *const u16, port: *const u16) {
    let string = |s| String::from_utf16_lossy(PCWSTR(s).as_wide());
    let port = string(port).to_ascii_lowercase();
    let connection = if port.contains("usb") {
        "usb"
    } else if ["wsd", "http", "net", "tcp", "escl"]
        .iter()
        .any(|s| port.contains(s))
    {
        "lan"
    } else {
        "wia"
    };
    with_session(ctx, |s| {
        s.devices.push(Device {
            id: string(id),
            name: string(name),
            connection,
        })
    });
}

unsafe extern "C" fn options(
    ctx: Context,
    feeder: i32,
    duplex: i32,
    dpi: *const i32,
    nd: usize,
    color: *const i32,
    nc: usize,
    paper: *const i32,
    np: usize,
) {
    with_session(ctx, |s| {
        s.sources.push(Source {
            feeder: feeder != 0,
            duplex: duplex != 0,
            dpi: slice::from_raw_parts(dpi, nd).to_vec(),
            color: slice::from_raw_parts(color, nc).to_vec(),
            paper: slice::from_raw_parts(paper, np).to_vec(),
        })
    });
}

unsafe extern "C" fn page(ctx: Context, bytes: *const u8, len: usize) -> i32 {
    with_session(ctx, |session| {
        if !bytes.is_null() {
            let buffer = slice::from_raw_parts(bytes, len);
            if session.count >= 100 || !buffer.starts_with(b"BM") {
                session.error = Some("driver".into());
                return 0;
            }
            if session
                .channel
                .as_ref()
                .unwrap()
                .send(Response::new(buffer.to_vec()))
                .is_err()
            {
                session.error = Some("driver".into());
                return 0;
            }
            session.count += 1;
        }
        i32::from(!session.cancel.load(Ordering::Acquire) && session.error.is_none())
    })
}

impl Session {
    pub(super) fn run(
        &mut self,
        id: Option<&str>,
        settings: Option<&Settings>,
    ) -> Result<(), String> {
        if id.is_some_and(|s| s.is_empty() || s.len() > 4096 || s.contains('\0')) {
            return Err("offline".into());
        }
        let key = id.map(|s| s.encode_utf16().chain([0]).collect::<Vec<_>>());
        let request = settings.map(|s| Request {
            feeder: s.feeder.into(),
            duplex: s.duplex.into(),
            dpi: s.dpi,
            color: s.color,
            paper: s.paper,
            limit: s.limit,
        });
        let mut ctx = Mutex::new(std::mem::replace(self, Session::new()));
        // Synchronous bridge. All strings, vectors and stream bytes are copied
        // inside callbacks. COM may call back from a different MTA thread.
        let hr = unsafe {
            tk_wia(
                ptr::from_mut(&mut ctx).cast(),
                key.as_ref().map_or(ptr::null(), |k| k.as_ptr()),
                request.as_ref().map_or(ptr::null(), ptr::from_ref),
                device,
                options,
                page,
            )
        };
        *self = ctx.into_inner().map_err(|_| "driver")?;
        match hr as u32 {
            0 => Ok(()),
            1 | 0x800704c7 => Err("cancelled".into()),
            0x80210002 | 0x80210004 => Err("jam".into()),
            0x80210003 => Err("empty".into()),
            0x80210005 | 0x8021000a | 0x8007048f => Err("offline".into()),
            0x80210006 | 0x8021000d => Err("busy".into()),
            0x80070057 => Err("settings".into()),
            _ => Err(format!("0x{:08X}", hr as u32)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn completed_page_precedes_cancellation() {
        let (tx, rx) = std::sync::mpsc::channel();
        let mut session = Session::new();
        session.channel = Some(Channel::new(move |message| {
            if let tauri::ipc::InvokeResponseBody::Raw(data) = message {
                tx.send(data).unwrap();
            }
            Ok(())
        }));
        let cancel = session.cancel.clone();
        let mut session = Mutex::new(session);
        let ctx = ptr::from_mut(&mut session).cast();
        let data = b"BM-test-page";
        unsafe {
            assert_eq!(page(ctx, data.as_ptr(), data.len()), 1);
            cancel.store(true, Ordering::Release);
            assert_eq!(page(ctx, ptr::null(), 0), 0);
        }
        assert_eq!(rx.try_recv().unwrap(), data);
        assert_eq!(session.lock().unwrap().count, 1);
    }

    #[test]
    fn enumerate_windows_devices_without_acquiring() {
        let mut session = Session::new();
        session.run(None, None).unwrap();
        println!("WIA scanners: {}", session.devices.len());
        assert!(session.devices.iter().all(|d| !d.id.is_empty()));
    }
}
