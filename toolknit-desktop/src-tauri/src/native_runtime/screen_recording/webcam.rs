use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Arc, Mutex,
};
use std::time::{Duration, Instant};
use windows::{
    core::Interface,
    Win32::{
        Media::MediaFoundation::*,
        System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_MULTITHREADED},
    },
};

pub(super) struct Frame {
    pub(super) bytes: Vec<u8>,
    pub(super) width: u32,
    pub(super) height: u32,
}

type Latest = Arc<Mutex<Option<(Instant, Arc<Frame>)>>>;

pub(super) struct Camera {
    latest: Latest,
    stop: Arc<AtomicBool>,
}

impl Camera {
    pub(super) fn start() -> Result<Self, &'static str> {
        let camera = Self {
            latest: Arc::new(Mutex::new(None)),
            stop: Arc::new(AtomicBool::new(false)),
        };
        let latest = camera.latest.clone();
        let stop = camera.stop.clone();
        let (ready, first) = mpsc::sync_channel(1);
        let operation_id = super::trace::current();
        std::thread::spawn(move || {
            super::trace::worker(operation_id, || {
                if let Err(error) = read_camera(&stop, &latest, &ready) {
                    super::diagnostics::warn("TK-REC-008", "camera-read", error);
                }
            })
        });
        first
            .recv_timeout(Duration::from_secs(5))
            .map_err(|error| {
                super::diagnostics::warn("TK-REC-008", "camera-first-frame", error);
                "cameraFailed"
            })?;
        Ok(camera)
    }

    pub(super) fn frame(&self) -> Option<Arc<Frame>> {
        let current = self.latest.lock().ok()?;
        let (time, frame) = current.as_ref()?;
        (time.elapsed() <= Duration::from_secs(2)).then(|| frame.clone())
    }
}

impl Drop for Camera {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

struct MediaFoundation;
impl Drop for MediaFoundation {
    fn drop(&mut self) {
        unsafe {
            let _ = MFShutdown();
            CoUninitialize();
        }
    }
}

const VIDEO: u32 = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;

fn read_camera(
    stop: &AtomicBool,
    latest: &Latest,
    ready: &mpsc::SyncSender<()>,
) -> windows::core::Result<()> {
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        if let Err(error) = MFStartup(MF_VERSION, MFSTARTUP_FULL) {
            CoUninitialize();
            return Err(error);
        }
        let _foundation = MediaFoundation;
        let mut attributes = None;
        MFCreateAttributes(&mut attributes, 1)?;
        let attributes = attributes.ok_or_else(windows::core::Error::from_win32)?;
        attributes.SetGUID(
            &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE,
            &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID,
        )?;
        let mut count = 0;
        let mut raw = std::ptr::null_mut();
        MFEnumDeviceSources(&attributes, &mut raw, &mut count)?;
        let mut activation = None;
        if !raw.is_null() {
            for index in 0..count as usize {
                let entry = raw.add(index).read();
                if activation.is_none() {
                    activation = entry;
                }
            }
            CoTaskMemFree(Some(raw.cast()));
        }
        let activation = activation
            .ok_or_else(|| windows::core::Error::from(MF_E_NO_CAPTURE_DEVICES_AVAILABLE))?;
        let source: IMFMediaSource = activation.ActivateObject()?;
        let result = read_source(&source, stop, latest, ready);
        let _ = source.Shutdown();
        result
    }
}

unsafe fn read_source(
    source: &IMFMediaSource,
    stop: &AtomicBool,
    latest: &Latest,
    ready: &mpsc::SyncSender<()>,
) -> windows::core::Result<()> {
    let mut attributes = None;
    MFCreateAttributes(&mut attributes, 1)?;
    let attributes = attributes.ok_or_else(windows::core::Error::from_win32)?;
    attributes.SetUINT32(&MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, 1)?;
    let reader = MFCreateSourceReaderFromMediaSource(source, &attributes)?;
    let output = MFCreateMediaType()?;
    output.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
    output.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_RGB32)?;
    if let Some((index, _)) = preferred_size(&reader) {
        if let Ok(native) = reader.GetNativeMediaType(VIDEO, index) {
            let _ = reader.SetCurrentMediaType(VIDEO, None, &native);
        }
    }
    reader.SetCurrentMediaType(VIDEO, None, &output)?;
    let format = reader.GetCurrentMediaType(VIDEO)?;
    let size = format.GetUINT64(&MF_MT_FRAME_SIZE)?;
    let (width, height) = ((size >> 32) as u32, size as u32);
    if width == 0 || height == 0 || width > 4096 || height > 2160 {
        return Err(MF_E_INVALIDMEDIATYPE.into());
    }
    let stride = format
        .GetUINT32(&MF_MT_DEFAULT_STRIDE)
        .map_or(-(width as i32 * 4), |value| value as i32);
    let mut announced = false;
    while !stop.load(Ordering::Acquire) {
        let mut sample = None;
        let mut flags = 0;
        reader.ReadSample(VIDEO, 0, None, Some(&mut flags), None, Some(&mut sample))?;
        if flags & (MF_SOURCE_READERF_ENDOFSTREAM.0 | MF_SOURCE_READERF_ERROR.0) as u32 != 0 {
            break;
        }
        let Some(sample) = sample else { continue };
        let buffer = sample.ConvertToContiguousBuffer()?;
        if let Some(frame) = copy_frame(&buffer, width, height, stride)? {
            if let Ok(mut current) = latest.lock() {
                *current = Some((Instant::now(), Arc::new(frame)));
            }
            if !announced {
                if ready.send(()).is_err() {
                    break;
                }
                announced = true;
            }
        }
    }
    Ok(())
}

unsafe fn preferred_size(reader: &IMFSourceReader) -> Option<(u32, u32)> {
    (0..128)
        .map_while(|index| {
            reader
                .GetNativeMediaType(VIDEO, index)
                .ok()
                .map(|format| (index, format))
        })
        .filter_map(|(index, format)| {
            let size = format.GetUINT64(&MF_MT_FRAME_SIZE).ok()?;
            let (width, height) = ((size >> 32) as u32, size as u32);
            let score = width.abs_diff(640) + height.abs_diff(480);
            Some((index, score))
        })
        .min_by_key(|(_, score)| *score)
}

unsafe fn copy_frame(
    buffer: &IMFMediaBuffer,
    width: u32,
    height: u32,
    stride: i32,
) -> windows::core::Result<Option<Frame>> {
    let mut bytes = vec![0; (width * height * 4) as usize];
    let row_bytes = width as usize * 4;
    if let Ok(two_d) = buffer.cast::<IMF2DBuffer>() {
        let (mut pixels, mut pitch) = (std::ptr::null_mut(), 0);
        two_d.Lock2D(&mut pixels, &mut pitch)?;
        if pixels.is_null() || (pitch.unsigned_abs() as usize) < row_bytes {
            two_d.Unlock2D()?;
            return Ok(None);
        }
        for (index, row) in bytes.chunks_exact_mut(row_bytes).enumerate() {
            row.copy_from_slice(std::slice::from_raw_parts(
                pixels.offset(index as isize * pitch as isize),
                row_bytes,
            ));
        }
        two_d.Unlock2D()?;
    } else {
        let (mut pixels, mut length) = (std::ptr::null_mut(), 0);
        buffer.Lock(&mut pixels, None, Some(&mut length))?;
        let pitch = stride.unsigned_abs() as usize;
        if pixels.is_null()
            || pitch < row_bytes
            || (length as usize) < pitch.saturating_mul(height as usize - 1) + row_bytes
        {
            buffer.Unlock()?;
            return Ok(None);
        }
        for (index, row) in bytes.chunks_exact_mut(row_bytes).enumerate() {
            let source = if stride < 0 {
                height as usize - 1 - index
            } else {
                index
            };
            row.copy_from_slice(std::slice::from_raw_parts(
                pixels.add(source * pitch),
                row_bytes,
            ));
        }
        buffer.Unlock()?;
    }
    Ok(Some(Frame {
        bytes,
        width,
        height,
    }))
}
