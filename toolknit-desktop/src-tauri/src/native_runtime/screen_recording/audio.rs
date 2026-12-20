use super::{AudioOptions, CaptureError, LiveControls, Segment};
use std::{
    fs::File,
    io::{BufWriter, Write},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use windows::core::{Interface, GUID, HSTRING};
use windows::Win32::{
    Foundation::{CloseHandle, HANDLE},
    Media::Audio::{
        eCapture, eMultimedia, eRender, Endpoints::IAudioMeterInformation, IAudioCaptureClient,
        IAudioClient, IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator,
        AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY, AUDCLNT_BUFFERFLAGS_SILENT,
        AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR, AUDCLNT_E_DEVICE_INVALIDATED,
        AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
        AUDCLNT_STREAMFLAGS_EVENTCALLBACK, AUDCLNT_STREAMFLAGS_LOOPBACK,
        AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, DEVICE_STATE_ACTIVE, WAVEFORMATEX,
        WAVE_FORMAT_PCM,
    },
    System::Threading::{CreateEventW, WaitForMultipleObjects},
    System::{
        Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER, STGM_READ},
        Performance::{QueryPerformanceCounter, QueryPerformanceFrequency},
    },
    UI::Shell::PropertiesSystem::PROPERTYKEY,
};
use windows_capture::encoder::VideoEncoder;

fn report(code: &'static str, error: impl std::fmt::Display) -> &'static str {
    let stage = match code {
        "systemSoundFailed" => "system-audio-start",
        "microphoneFailed" => "microphone-start",
        "applicationAudioFailed" => "application-audio-start",
        _ => "audio-operation",
    };
    super::super::diagnostics::warn_code("TK-REC-003", stage, code, error);
    code
}

use windows::Win32::Media::Audio::{
    ActivateAudioInterfaceAsync, IActivateAudioInterfaceAsyncOperation,
    IActivateAudioInterfaceCompletionHandler, IActivateAudioInterfaceCompletionHandler_Impl,
    AUDIOCLIENT_ACTIVATION_PARAMS, AUDIOCLIENT_ACTIVATION_PARAMS_0,
    AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK, AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS,
    PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE, VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
};
use windows::Win32::System::Com::IAgileObject;

#[windows::core::implement(IActivateAudioInterfaceCompletionHandler, IAgileObject)]
struct ProcessAudioActivation(std::sync::mpsc::SyncSender<windows::core::Result<ActivatedClient>>);

struct ActivatedClient(IAudioClient);

// Windows runs this callback in the MTA. The recording thread also enters
// that apartment before activation, so it can receive the same COM reference.
unsafe impl Send for ActivatedClient {}

impl IActivateAudioInterfaceCompletionHandler_Impl for ProcessAudioActivation {
    fn ActivateCompleted(
        &self,
        operation: Option<&IActivateAudioInterfaceAsyncOperation>,
    ) -> windows::core::Result<()> {
        let activate = || unsafe {
            let operation = operation.ok_or_else(windows::core::Error::from_win32)?;
            let mut result = windows::core::HRESULT(0);
            let mut client = None;
            operation.GetActivateResult(&mut result, &mut client)?;
            result.ok()?;
            let client: IAudioClient = client
                .ok_or_else(windows::core::Error::from_win32)?
                .cast()?;
            Ok(ActivatedClient(client))
        };
        let _ = self.0.send(activate());
        Ok(())
    }
}

impl windows::Win32::System::Com::IAgileObject_Impl for ProcessAudioActivation {}

fn process_client(pid: u32) -> windows::core::Result<IAudioClient> {
    use windows::core::{imp, PROPVARIANT};
    let mut options = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: pid,
                ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
            },
        },
    };
    let mut raw: imp::PROPVARIANT = unsafe { std::mem::zeroed() };
    raw.Anonymous.Anonymous.vt = 65; // VT_BLOB
    raw.Anonymous.Anonymous.Anonymous.blob = imp::BLOB {
        cbSize: std::mem::size_of_val(&options) as u32,
        pBlobData: (&mut options as *mut AUDIOCLIENT_ACTIVATION_PARAMS).cast(),
    };
    // The blob borrows this stack allocation. PropVariantClear must not free it.
    let variant = std::mem::ManuallyDrop::new(unsafe { PROPVARIANT::from_raw(raw) });
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    let callback: IActivateAudioInterfaceCompletionHandler = ProcessAudioActivation(send).into();
    let _operation = unsafe {
        ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(&*variant),
            &callback,
        )?
    };
    let client = receive
        .recv_timeout(Duration::from_secs(3))
        .map_err(|_| windows::core::Error::from(windows::core::HRESULT(0x800705B4u32 as i32)))??;
    Ok(client.0)
}

const SAMPLE_RATE: u32 = 48_000;
const BYTES_PER_FRAME: usize = 4;
const AUDIO_DELAY: Duration = Duration::from_millis(100);
const MAX_QUEUED_FRAMES: usize = SAMPLE_RATE as usize * 2;

struct Clock {
    instant: Instant,
    ticks: i128,
}

fn sample_count(duration: Duration) -> u64 {
    (duration.as_nanos() * u128::from(SAMPLE_RATE) / 1_000_000_000) as u64
}

fn packet_slice(
    clock: &Clock,
    segment: &Segment,
    first_tick: i128,
    frames: usize,
) -> Option<(u64, std::ops::Range<usize>)> {
    let relative = ((first_tick - clock.ticks_at(segment.start)) * i128::from(SAMPLE_RATE))
        .div_euclid(10_000_000);
    let from = relative.saturating_neg().max(0).min(frames as i128) as usize;
    let to = segment.end.map_or(frames, |end| {
        let limit = sample_count(segment.offset + end.duration_since(segment.start))
            - sample_count(segment.offset);
        (i128::from(limit) - relative).clamp(0, frames as i128) as usize
    });
    (from < to).then(|| {
        let output = sample_count(segment.offset) + (relative + from as i128) as u64;
        (output, from * BYTES_PER_FRAME..to * BYTES_PER_FRAME)
    })
}

impl Clock {
    fn new() -> windows::core::Result<Self> {
        let mut frequency = 0;
        let mut counter = 0;
        unsafe {
            QueryPerformanceFrequency(&mut frequency)?;
            QueryPerformanceCounter(&mut counter)?;
        }
        Ok(Self {
            instant: Instant::now(),
            ticks: i128::from(counter) * 10_000_000 / i128::from(frequency),
        })
    }

    fn ticks_at(&self, instant: Instant) -> i128 {
        self.ticks + instant.saturating_duration_since(self.instant).as_nanos() as i128 / 100
            - self.instant.saturating_duration_since(instant).as_nanos() as i128 / 100
    }
}

#[path = "audio_signal.rs"]
mod signal;
use signal::{Mixer, Timeline};
type Queue = Arc<Mutex<Timeline>>;

struct Wake(HANDLE);
impl Drop for Wake {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

struct Endpoint {
    client: IAudioClient,
    capture: IAudioCaptureClient,
    wake: Option<Wake>,
    next_tick: Option<i128>,
    device: Option<IMMDevice>,
    changed_at: Option<Instant>,
    disconnected: bool,
    last_reconnect_failure: Option<(&'static str, i32)>,
    level: f32,
}

fn enumerator() -> windows::core::Result<IMMDeviceEnumerator> {
    unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER) }
}

fn device(
    enumerator: &IMMDeviceEnumerator,
    loopback: bool,
    id: Option<&str>,
) -> windows::core::Result<IMMDevice> {
    unsafe {
        if let Some(id) = id.filter(|_| !loopback) {
            let device = enumerator.GetDevice(&HSTRING::from(id))?;
            let endpoint = device.cast::<windows::Win32::Media::Audio::IMMEndpoint>()?;
            if endpoint.GetDataFlow()? != eCapture {
                return Err(windows::core::Error::from_win32());
            }
            return Ok(device);
        }
        enumerator.GetDefaultAudioEndpoint(if loopback { eRender } else { eCapture }, eMultimedia)
    }
}

#[derive(serde::Serialize)]
pub(in crate::native_runtime::screen_recording) struct Device {
    id: String,
    name: String,
}

pub(super) fn devices() -> windows::core::Result<Vec<Device>> {
    const FRIENDLY_NAME: PROPERTYKEY = PROPERTYKEY {
        fmtid: GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0),
        pid: 14,
    };
    unsafe {
        let collection = enumerator()?.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE)?;
        (0..collection.GetCount()?)
            .map(|index| {
                let device = collection.Item(index)?;
                let raw = device.GetId()?;
                let id = raw.to_string();
                CoTaskMemFree(Some(raw.0.cast()));
                let id = id?;
                let name = device
                    .OpenPropertyStore(STGM_READ)
                    .and_then(|store| store.GetValue(&FRIENDLY_NAME))
                    .map(|value| value.to_string())
                    .unwrap_or_else(|_| id.clone());
                Ok(Device { id, name })
            })
            .collect()
    }
}

pub(super) fn levels(
    system: bool,
    mic: bool,
    id: Option<&str>,
) -> windows::core::Result<[Option<f32>; 2]> {
    let enumerator = enumerator()?;
    let peak = |loopback, id| unsafe {
        let device = device(&enumerator, loopback, id).ok()?;
        let meter: IAudioMeterInformation = device.Activate(CLSCTX_INPROC_SERVER, None).ok()?;
        meter.GetPeakValue().ok()
    };
    Ok([
        system.then(|| peak(true, None)).flatten(),
        mic.then(|| peak(false, id)).flatten(),
    ])
}

impl Endpoint {
    fn start(
        enumerator: &IMMDeviceEnumerator,
        loopback: bool,
        id: Option<&str>,
    ) -> windows::core::Result<Self> {
        let endpoint = Self::open(enumerator, loopback, id)?;
        unsafe { endpoint.client.Start()? };
        Ok(endpoint)
    }

    fn open(
        enumerator: &IMMDeviceEnumerator,
        loopback: bool,
        id: Option<&str>,
    ) -> windows::core::Result<Self> {
        Self::open_device(device(enumerator, loopback, id)?, loopback)
    }

    fn open_device(device: IMMDevice, loopback: bool) -> windows::core::Result<Self> {
        let open = |events| {
            let client: IAudioClient = unsafe { device.Activate(CLSCTX_INPROC_SERVER, None)? };
            Self::initialize(client, loopback, events)
        };
        let mut endpoint = open(true).or_else(|_| open(false))?;
        endpoint.device = Some(device);
        Ok(endpoint)
    }

    fn initialize(
        client: IAudioClient,
        loopback: bool,
        events: bool,
    ) -> windows::core::Result<Self> {
        let mut flags =
            AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        if loopback {
            flags |= AUDCLNT_STREAMFLAGS_LOOPBACK;
        }
        let wake = if events {
            flags |= AUDCLNT_STREAMFLAGS_EVENTCALLBACK;
            Some(Wake(unsafe { CreateEventW(None, false, false, None)? }))
        } else {
            None
        };
        let format = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_PCM as u16,
            nChannels: 2,
            nSamplesPerSec: SAMPLE_RATE,
            nAvgBytesPerSec: SAMPLE_RATE * BYTES_PER_FRAME as u32,
            nBlockAlign: BYTES_PER_FRAME as u16,
            wBitsPerSample: 16,
            cbSize: 0,
        };
        unsafe {
            client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 2_500_000, 0, &format, None)?;
            if let Some(event) = &wake {
                client.SetEventHandle(event.0)?;
            }
            let capture = client.GetService()?;
            Ok(Self {
                client,
                capture,
                wake,
                next_tick: None,
                device: None,
                changed_at: None,
                disconnected: false,
                last_reconnect_failure: None,
                level: 0.0,
            })
        }
    }

    fn reconnect(
        device: &IMMDevice,
        loopback: bool,
        running: bool,
    ) -> Result<Self, (&'static str, windows::core::Error)> {
        #[cfg(test)]
        if !loopback
            && TEST_MICROPHONE_OFFLINE_UNTIL
                .with(|until| until.get().is_some_and(|end| Instant::now() < end))
        {
            return Err((
                "audioReconnectDeviceUnavailable",
                windows::core::Error::from_hresult(AUDCLNT_E_DEVICE_INVALIDATED),
            ));
        }
        Self::check_device(device).map_err(|error| ("audioReconnectDeviceUnavailable", error))?;

        #[cfg(test)]
        let test_step = if loopback {
            0
        } else {
            TEST_MICROPHONE_RECONNECT_FAILURES.with(|remaining| {
                let step = remaining.get();
                remaining.set(step.saturating_sub(1));
                step
            })
        };
        #[cfg(test)]
        if test_step > 2 {
            return Err((
                "audioReconnectOpenFailed",
                windows::core::Error::from_hresult(windows::Win32::Foundation::E_ACCESSDENIED),
            ));
        }
        let endpoint = Self::open_device(device.clone(), loopback)
            .map_err(|error| ("audioReconnectOpenFailed", error))?;
        if running {
            #[cfg(test)]
            if test_step != 0 {
                return Err((
                    "audioReconnectStartFailed",
                    windows::core::Error::from_hresult(AUDCLNT_E_DEVICE_INVALIDATED),
                ));
            }
            unsafe { endpoint.client.Start() }
                .map_err(|error| ("audioReconnectStartFailed", error))?;
        }
        Ok(endpoint)
    }

    fn check_device(device: &IMMDevice) -> windows::core::Result<()> {
        let mut state = 0;
        // The 0.54 binding types the COM return value as DEVICE_STATE and writes
        // the actual device state through the out parameter.
        let result = unsafe { device.GetState(&mut state) };
        windows::core::HRESULT(result.0 as i32).ok()?;
        if state != DEVICE_STATE_ACTIVE.0 {
            return Err(windows::core::Error::from_hresult(
                AUDCLNT_E_DEVICE_INVALIDATED,
            ));
        }
        Ok(())
    }

    fn read(
        &mut self,
        clock: &Clock,
        segments: &[Segment],
        queue: &Queue,
        muted: bool,
    ) -> windows::core::Result<()> {
        self.level *= 0.96;
        let cutoff = self.changed_at.map(|time| clock.ticks_at(time));
        // Bound each drain even if the device supplies new packets while we read.
        for _ in 0..64 {
            unsafe {
                if self.capture.GetNextPacketSize()? == 0 {
                    break;
                }
                let (mut data, mut count, mut flags, mut timestamp) =
                    (std::ptr::null_mut(), 0, 0, 0);
                self.capture.GetBuffer(
                    &mut data,
                    &mut count,
                    &mut flags,
                    None,
                    Some(&mut timestamp),
                )?;
                let broken = flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY.0 as u32 != 0;
                let span = i128::from(count) * 10_000_000 / i128::from(SAMPLE_RATE);
                let now = clock.ticks_at(Instant::now());
                let first_tick = if flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR.0 as u32 == 0
                    && timestamp != 0
                {
                    i128::from(timestamp)
                } else {
                    self.next_tick
                        .filter(|tick| !broken && (now - tick).abs() < 2_500_000)
                        .unwrap_or(now - span)
                };
                self.next_tick = Some(first_tick + span);
                if !muted && !data.is_null() && flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 == 0 {
                    let bytes = std::slice::from_raw_parts(data, count as usize * BYTES_PER_FRAME);
                    // A single packet may straddle a rapid pause/resume. Append
                    // both recorded slices in order; the FIFO cannot backfill.
                    for segment in segments {
                        if let Some((output, mut range)) =
                            packet_slice(clock, segment, first_tick, count as usize)
                        {
                            let skip = cutoff.map_or(0, |time| {
                                let ticks = (time - first_tick).max(0);
                                let first = ((ticks * i128::from(SAMPLE_RATE) + 9_999_999)
                                    / 10_000_000)
                                    as usize
                                    * BYTES_PER_FRAME;
                                first.saturating_sub(range.start).min(range.len())
                            });
                            range.start += skip;
                            let samples = &bytes[range];
                            self.level =
                                samples.chunks_exact(2).fold(self.level, |peak, sample| {
                                    peak.max(
                                        f32::from(
                                            i16::from_le_bytes([sample[0], sample[1]])
                                                .unsigned_abs(),
                                        ) / 32768.0,
                                    )
                                });
                            queue.lock().unwrap_or_else(|e| e.into_inner()).push(
                                output + (skip / BYTES_PER_FRAME) as u64,
                                samples,
                                broken,
                            );
                        }
                    }
                }
                self.capture.ReleaseBuffer(count)?;
            }
        }
        Ok(())
    }
}

impl Drop for Endpoint {
    fn drop(&mut self) {
        let _ = unsafe { self.client.Stop() };
    }
}

struct Devices {
    endpoints: Vec<Endpoint>,
    clock: Clock,
    running: bool,
    has_system_sound: bool,
    next_device_check: Instant,
}

#[cfg(test)]
thread_local! {
    pub(super) static TEST_MICROPHONE_OFFLINE_UNTIL: std::cell::Cell<Option<Instant>> = const { std::cell::Cell::new(None) };
    pub(super) static TEST_MICROPHONE_RECONNECT_FAILURES: std::cell::Cell<u8> = const { std::cell::Cell::new(0) };
}

impl Devices {
    fn start(
        options: AudioOptions,
        microphone_id: Option<&str>,
        application_pid: Option<u32>,
    ) -> Result<Self, &'static str> {
        let clock = Clock::new().map_err(|error| report("audioFailed", error))?;
        let enumerator = enumerator().map_err(|error| report("audioFailed", error))?;
        let mut endpoints = Vec::with_capacity(2);
        if options.system_sound {
            let system = if let Some(pid) = application_pid {
                (|| {
                    let endpoint = Endpoint::initialize(process_client(pid)?, true, true)
                        .or_else(|_| Endpoint::initialize(process_client(pid)?, true, false))?;
                    unsafe {
                        endpoint.client.Start()?;
                    }
                    Ok::<_, windows::core::Error>(endpoint)
                })()
                .map_err(|error| report("applicationAudioFailed", error))?
            } else {
                Endpoint::start(&enumerator, true, None)
                    .map_err(|error| report("systemSoundFailed", error))?
            };
            endpoints.push(system);
        }
        if options.microphone {
            endpoints.push(
                Endpoint::start(&enumerator, false, microphone_id)
                    .map_err(|error| report("microphoneFailed", error))?,
            );
        }
        Ok(Self {
            endpoints,
            clock,
            running: true,
            has_system_sound: options.system_sound,
            next_device_check: Instant::now(),
        })
    }

    pub(super) fn read(
        &mut self,
        segments: &[Segment],
        queues: &[Queue],
        running: bool,
        controls: &std::sync::Mutex<LiveControls>,
    ) {
        let now = Instant::now();
        let poll_devices = now >= self.next_device_check;
        if poll_devices {
            self.next_device_check = now + Duration::from_millis(250);
        }
        let snapshot = controls.lock().unwrap_or_else(|error| error.into_inner());
        let statuses = [snapshot.system_sound, snapshot.microphone];
        drop(snapshot);
        for (index, endpoint) in self.endpoints.iter_mut().enumerate() {
            let system = self.has_system_sound && index == 0;
            let status = statuses[usize::from(!system)];
            let stage = if system {
                "system-audio-live"
            } else {
                "microphone-live"
            };
            #[cfg(test)]
            let offline = !system
                && TEST_MICROPHONE_OFFLINE_UNTIL
                    .with(|until| until.get().is_some_and(|end| now < end));
            if endpoint.disconnected {
                if !poll_devices {
                    continue;
                }
                let Some(device) = endpoint.device.as_ref() else {
                    continue;
                };
                let reconnect_stage = if system {
                    "system-audio-reconnect"
                } else {
                    "microphone-reconnect"
                };
                match Endpoint::reconnect(device, system, self.running) {
                    Ok(reopened) => {
                        *endpoint = reopened;
                        super::super::trace::stage("recording", reconnect_stage, "ok");
                        super::super::trace::stage("recording", stage, "ok");
                    }
                    Err((code, error)) => {
                        let failure = (code, error.code().0);
                        if endpoint.last_reconnect_failure != Some(failure) {
                            super::super::diagnostics::warn_interruption(
                                reconnect_stage,
                                code,
                                error,
                            );
                            endpoint.last_reconnect_failure = Some(failure);
                        }
                        continue;
                    }
                }
            }
            if endpoint.changed_at != status.changed_at {
                endpoint.changed_at = status.changed_at;
                queues[index]
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .boundary();
                endpoint.next_tick = None;
                endpoint.level = 0.0;
            }
            let result = (|| {
                #[cfg(test)]
                if offline {
                    return Err(windows::core::Error::from_hresult(
                        AUDCLNT_E_DEVICE_INVALIDATED,
                    ));
                }
                if poll_devices {
                    if let Some(device) = endpoint.device.as_ref() {
                        Endpoint::check_device(device)?;
                    }
                }
                if self.running {
                    endpoint.read(&self.clock, segments, &queues[index], status.muted)?;
                }
                if self.running != running {
                    queues[index]
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .boundary();
                    endpoint.next_tick = None;
                    unsafe {
                        if running {
                            endpoint.client.Start()?;
                        } else {
                            endpoint.client.Stop()?;
                            endpoint.client.Reset()?;
                        }
                    }
                }
                Ok::<(), windows::core::Error>(())
            })();
            if let Err(error) = result {
                endpoint.disconnected = true;
                queues[index]
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .boundary();
                endpoint.next_tick = None;
                let code = if system {
                    "systemDisconnected"
                } else {
                    "microphoneDisconnected"
                };
                super::super::diagnostics::warn_interruption(stage, code, error);
            }
            let mut controls = controls.lock().unwrap_or_else(|error| error.into_inner());
            let live = if system {
                &mut controls.system_sound
            } else {
                &mut controls.microphone
            };
            live.disconnected = endpoint.disconnected;
            if live.changed_at == status.changed_at {
                live.level = if running && !live.muted && !live.disconnected {
                    endpoint.level
                } else {
                    0.0
                };
            }
        }
        self.running = running;
    }

    fn wait(&self) {
        let mut events = [HANDLE::default(); 2];
        let mut count = 0;
        for device in &self.endpoints {
            if let Some(event) = device.wake.as_ref().filter(|_| !device.disconnected) {
                events[count] = event.0;
                count += 1;
            }
        }
        if count == 0 || !self.running {
            std::thread::sleep(Duration::from_millis(5));
        } else {
            let timeout = if count < self.endpoints.len() { 5 } else { 12 };
            unsafe {
                WaitForMultipleObjects(&events[..count], false, timeout);
            }
        }
    }
}

pub(super) struct AudioCapture {
    worker: Option<std::thread::JoinHandle<()>>,
    stop: Arc<AtomicBool>,
    queues: Vec<Queue>,
    has_system: bool,
    mixer: Mixer,
    sent: u64,
    pcm: Vec<u8>,
    stems: Vec<BufWriter<File>>,
}

impl Drop for AudioCapture {
    fn drop(&mut self) {
        self.stop();
    }
}

impl AudioCapture {
    pub(super) fn start(
        options: AudioOptions,
        microphone_id: Option<&str>,
        application_pid: Option<u32>,
        stems: Vec<File>,
        timeline: Arc<super::RecordingTimeline>,
        controls: Arc<Mutex<LiveControls>>,
    ) -> Result<Option<Self>, &'static str> {
        let count = usize::from(options.system_sound) + usize::from(options.microphone);
        if count == 0 {
            return Ok(None);
        }
        let queues: Vec<Queue> = (0..count).map(|_| Queue::default()).collect();
        let captures = queues.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let stopping = stop.clone();
        let microphone = microphone_id.map(str::to_owned);
        let operation = super::super::trace::current();
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let worker = std::thread::Builder::new()
            .name("recording-audio".into())
            .spawn(move || {
                super::super::trace::worker(operation, || {
                    let _apartment = match super::Apartment::enter() {
                        Ok(value) => value,
                        Err(error) => {
                            let _ = tx.send(Err(report("audioFailed", error)));
                            return;
                        }
                    };
                    let mut devices =
                        match Devices::start(options, microphone.as_deref(), application_pid) {
                            Ok(devices) => devices,
                            Err(code) => {
                                let _ = tx.send(Err(code));
                                return;
                            }
                        };
                    if tx.send(Ok(())).is_err() {
                        return;
                    }
                    let mut segments = Vec::new();
                    loop {
                        devices.wait();
                        let end = stopping.load(Ordering::Acquire);
                        // Never hold the recording clock over a driver call.
                        let running = {
                            let clock = timeline.lock();
                            let entries = clock.segments();
                            segments.clear();
                            segments.extend_from_slice(&entries[entries.len().saturating_sub(2)..]);
                            !end && (entries.is_empty() || clock.active_at(Instant::now()))
                        };
                        #[cfg(test)]
                        if std::mem::take(&mut controls.lock().unwrap().interrupt_microphone) {
                            TEST_MICROPHONE_OFFLINE_UNTIL
                                .with(|v| v.set(Some(Instant::now() + Duration::from_secs(2))));
                            TEST_MICROPHONE_RECONNECT_FAILURES.with(|v| v.set(4));
                        }
                        devices.read(&segments, &captures, running, &controls);
                        if end {
                            break;
                        }
                    }
                })
            })
            .map_err(|error| report("audioFailed", error))?;
        let mut capture = Self {
            worker: Some(worker),
            stop,
            queues,
            has_system: options.system_sound,
            mixer: Mixer::default(),
            sent: 0,
            pcm: Vec::new(),
            stems: vec![],
        };
        rx.recv().map_err(|_| "audioFailed")??;
        capture.replace_stems(stems);
        Ok(Some(capture))
    }

    pub(super) fn stop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            if worker.join().is_err() {
                super::super::diagnostics::warn(
                    "TK-REC-003",
                    "audio-operation",
                    "audioInterrupted",
                );
            }
            if self
                .queues
                .iter()
                .any(|q| q.lock().unwrap_or_else(|e| e.into_inner()).overruns > 0)
            {
                super::super::trace::warning("TK-REC-003", "audio-operation", "audioInterrupted");
            }
        }
    }

    pub(super) fn replace_stems(&mut self, stems: Vec<File>) {
        self.stems = stems.into_iter().map(BufWriter::new).collect();
    }

    pub(super) fn write(
        &mut self,
        encoder: &mut VideoEncoder,
        elapsed: Duration,
        finish: bool,
    ) -> Result<(), CaptureError> {
        let elapsed = if finish {
            elapsed
        } else {
            elapsed.saturating_sub(AUDIO_DELAY)
        };
        let end = sample_count(elapsed);
        // Feed Media Foundation whole 10 ms blocks except at a file boundary.
        while self.sent < end {
            let frame_count = (end - self.sent).min(480);
            if !finish && frame_count < 480 {
                break;
            }
            self.pcm.clear();
            let mut buffers = [[[0i16; 2]; 480]; 2];
            let size = frame_count as usize;
            for (index, queue) in self.queues.iter().enumerate() {
                let slot = index + usize::from(!self.has_system);
                let samples = &mut buffers[slot][..size];
                queue
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .drain(samples);
                if let Some(stem) = self.stems.get_mut(index) {
                    for [left, right] in samples {
                        stem.write_all(&left.to_le_bytes())?;
                        stem.write_all(&right.to_le_bytes())?;
                    }
                }
            }
            for i in 0..size {
                for sample in self.mixer.mix(buffers[0][i], buffers[1][i]) {
                    self.pcm.extend_from_slice(&sample.to_le_bytes());
                }
            }
            encoder.send_audio_buffer(&self.pcm, 0)?;
            self.sent += frame_count;
        }
        if finish {
            for stem in &mut self.stems {
                stem.flush()?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{packet_slice, Clock, Mixer, Segment, Timeline, MAX_QUEUED_FRAMES};
    use std::time::{Duration, Instant};

    #[test]
    fn packets_crossing_a_pause_keep_only_audio_inside_recorded_segments() {
        let start = Instant::now();
        let clock = Clock {
            instant: start,
            ticks: 0,
        };
        let before = Segment {
            start,
            end: Some(start + Duration::from_millis(20)),
            offset: Duration::ZERO,
        };
        let after = Segment {
            start: start + Duration::from_millis(30),
            end: None,
            offset: Duration::from_millis(20),
        };
        let packet_at_15ms = 150_000;
        let packet_frames = 1_200;
        assert_eq!(
            packet_slice(&clock, &before, packet_at_15ms, packet_frames),
            Some((720, 0..960))
        );
        assert_eq!(
            packet_slice(&clock, &after, packet_at_15ms, packet_frames),
            Some((960, 2_880..4_800))
        );
        assert_eq!(packet_slice(&clock, &after, 250_000, 240), None);
    }

    #[test]
    fn delayed_audio_is_aligned_with_the_video_sample_clock() {
        let mut system = Timeline::default();
        let mut microphone = Timeline::default();
        system.push(0, &[12, 0, 24, 0], false);
        microphone.push(1, &[6, 0, 8, 0], false);
        microphone.push(MAX_QUEUED_FRAMES as u64, &[1, 0, 2, 0], false);
        let mut a = [[0; 2]; 3];
        let mut b = a;
        system.drain(&mut a[..1]);
        system.drain(&mut a[1..]);
        microphone.drain(&mut b[..2]);
        microphone.drain(&mut b[2..]);
        let mut mixer = Mixer::default();
        assert_eq!(mixer.mix(a[0], b[0]), [12, 24]);
        assert_eq!(mixer.mix(a[1], b[1]), [6, 8]);
        assert_eq!(mixer.mix(a[2], b[2]), [0, 0]);
    }

    #[test]
    fn dual_sources_do_not_clip_and_single_source_keeps_its_level() {
        let mut mixer = Mixer::default();
        let tone = [8000, -8000];
        assert_eq!(mixer.mix(tone, [0; 2]), tone);
        assert_eq!(mixer.mix([0; 2], tone), tone);
        let full = [i16::MAX, i16::MIN];
        assert!(mixer
            .mix(full, full)
            .iter()
            .all(|x| x.unsigned_abs() <= 29203));
    }

    #[test]
    #[ignore = "requires Windows Media Foundation and FFmpeg, no recording devices"]
    fn synthetic_audio_survives_native_aac() {
        use super::super::{Apartment, Quality, TemporaryMp4, Video};
        use super::{AudioCapture, Queue};
        let _apartment = Apartment::enter().unwrap();
        let ffmpeg = crate::native_runtime::dependencies_runtime::get_ffmpeg_path().unwrap();
        let frame = vec![0; 320 * 180 * 4];
        for (system, mic, silent_mic) in [
            (true, false, false),
            (false, true, false),
            (true, true, true),
            (true, true, false),
        ] {
            let file = TemporaryMp4::create(&std::env::temp_dir()).unwrap();
            let mut encoder =
                Video::encoder(&file.path, (320, 180), true, Quality::Standard, 30).unwrap();
            let mut audio = AudioCapture {
                worker: None,
                stop: Default::default(),
                queues: (0..usize::from(system) + usize::from(mic))
                    .map(|_| Queue::default())
                    .collect(),
                has_system: system,
                mixer: Mixer::default(),
                sent: 0,
                pcm: vec![],
                stems: vec![],
            };
            for i in 0..200u64 {
                if i * 30 / 100 != (i + 1) * 30 / 100 {
                    encoder
                        .send_frame_buffer(&frame, ((i * 30 / 100) * 10_000_000 / 30) as i64)
                        .unwrap();
                }
                for (k, q) in audio.queues.iter().enumerate() {
                    let is_mic = !system || k == 1;
                    if is_mic && silent_mic {
                        continue;
                    }
                    let hz = if is_mic { 700.0 } else { 400.0 };
                    let bytes: Vec<_> = (0..480)
                        .flat_map(|n| {
                            let x = (6000.0
                                * (std::f64::consts::TAU * hz * n as f64 / 48000.0).sin())
                                as i16;
                            [x, x].into_iter().flat_map(i16::to_le_bytes)
                        })
                        .collect();
                    q.lock().unwrap().push(i * 480 + i % 2, &bytes, false);
                }
                // Simulate a half-second encoder stall while capture continues.
                if !(50..100).contains(&i) {
                    audio
                        .write(&mut encoder, Duration::from_millis((i + 1) * 10), i == 199)
                        .unwrap();
                }
            }
            encoder.finish().unwrap();
            let out = std::process::Command::new(&ffmpeg)
                .args(["-v", "error", "-i"])
                .arg(&file.path)
                .args(["-vn", "-ar", "48000", "-ac", "1", "-f", "s16le", "pipe:1"])
                .output()
                .unwrap();
            assert!(out.status.success());
            let samples: Vec<_> = out
                .stdout
                .chunks_exact(2)
                .map(|b| i16::from_le_bytes([b[0], b[1]]) as f64)
                .collect();
            assert!(
                samples.len().abs_diff(96000) <= 3072,
                "AAC duration: {}",
                samples.len()
            );
            let body = &samples[4800..91200];
            let expected = if system && mic && !silent_mic {
                6000.0
            } else {
                6000.0 / 2f64.sqrt()
            };
            let low = body
                .chunks_exact(480)
                .map(|b| (b.iter().map(|v| v * v).sum::<f64>() / 480.0).sqrt())
                .fold(f64::INFINITY, f64::min);
            let jump = body
                .windows(2)
                .map(|p| (p[1] - p[0]).abs())
                .fold(0.0, f64::max);
            println!("system={system} mic={mic} silent_mic={silent_mic}: min 10ms RMS={low:.0}, max step={jump:.0}");
            assert!(low > expected * 0.85 && low < expected * 1.15);
            assert!(jump < 1600.0);
        }
    }

    #[test]
    #[ignore = "requires a Windows default microphone"]
    fn default_microphone_accepts_recording_format() {
        use super::{CoCreateInstance, Endpoint, MMDeviceEnumerator, CLSCTX_INPROC_SERVER};
        let _apartment = super::super::Apartment::enter().expect("initialize COM");
        let enumerator =
            unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER) }
                .expect("enumerate audio devices");
        let _microphone =
            Endpoint::open(&enumerator, false, None).expect("initialize 48 kHz input");
    }
}
