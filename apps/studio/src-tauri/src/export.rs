use crate::{check_destination, write_error};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::Duration,
};
use tauri::{
    ipc::{InvokeBody, Request},
    State,
};
use tempfile::TempDir;

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
enum Format {
    PngSequence,
    Prores4444,
    H264,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderSettings {
    id: String,
    destination: PathBuf,
    format: Format,
    width: u32,
    height: u32,
    numerator: u32,
    denominator: u32,
    frames: u32,
    first_frame: u32,
}

struct RenderJob {
    settings: RenderSettings,
    video: Option<Video>,
    directory: TempDir,
    next_frame: u32,
}

struct Video {
    input: Option<ChildStdin>,
    child: Arc<Mutex<Child>>,
    output: PathBuf,
    log: PathBuf,
}

impl Drop for Video {
    fn drop(&mut self) {
        self.input.take();
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

struct Entry {
    cancelled: Arc<AtomicBool>,
    job: Arc<Mutex<Option<RenderJob>>>,
    child: Option<Arc<Mutex<Child>>>,
    finishing: bool,
}

pub struct RenderJobs {
    active: Arc<Mutex<HashMap<String, Entry>>>,
    resources: Option<PathBuf>,
}

impl RenderJobs {
    pub fn new(resources: Option<PathBuf>) -> Self {
        Self {
            active: Arc::new(Mutex::new(HashMap::new())),
            resources,
        }
    }

    fn binary(&self, name: &str) -> PathBuf {
        let suffix = if cfg!(windows) { ".exe" } else { "" };
        self.resources
            .as_ref()
            .map(|dir| dir.join("encoders").join(format!("{name}{suffix}")))
            .filter(|path| path.is_file())
            .or_else(|| {
                if !cfg!(target_os = "macos") {
                    return None;
                }
                ["/opt/homebrew/bin", "/usr/local/bin"]
                    .into_iter()
                    .map(|base| Path::new(base).join(name))
                    .find(|path| path.is_file())
            })
            .unwrap_or_else(|| PathBuf::from(format!("{name}{suffix}")))
    }
}

#[derive(Serialize)]
pub struct EncoderStatus {
    pub available: bool,
}

fn command(binary: &Path) -> Command {
    let mut process = Command::new(binary);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        process.creation_flags(0x0800_0000);
    }
    process.stdin(Stdio::null());
    process
}

fn present(path: &Path) -> bool {
    command(path)
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success())
}

#[tauri::command]
pub async fn encoder_status(state: State<'_, RenderJobs>) -> Result<EncoderStatus, String> {
    let encoder = state.binary("ffmpeg");
    let probe = state.binary("ffprobe");
    tauri::async_runtime::spawn_blocking(move || EncoderStatus {
        available: present(&encoder) && present(&probe),
    })
    .await
    .map_err(write_error)
}

#[tauri::command]
pub fn start_render(settings: RenderSettings, state: State<'_, RenderJobs>) -> Result<(), String> {
    if settings.id.len() != 36
        || !settings
            .id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
        || !(64..=7680).contains(&settings.width)
        || !(64..=7680).contains(&settings.height)
        || !(1..=36000).contains(&settings.frames)
        || settings.first_frame.saturating_add(settings.frames) > 36000
        || !(1..=120000).contains(&settings.numerator)
        || !(1..=1001).contains(&settings.denominator)
    {
        return Err("Invalid render settings.".into());
    }
    let path = &settings.destination;
    match settings.format {
        Format::PngSequence => check_destination(path, "png-sequence")?,
        Format::Prores4444 => check_destination(path, "mov")?,
        Format::H264 => check_destination(path, "mp4")?,
    }
    if path.exists() {
        return Err("The destination already exists. Choose a new name.".into());
    }
    if settings.format != Format::PngSequence
        && (settings.width % 2 != 0 || settings.height % 2 != 0)
    {
        return Err("Video dimensions must be even.".into());
    }
    let parent = path.parent().unwrap();
    let pixels = u64::from(settings.width) * u64::from(settings.height);
    let workspace = (pixels * 4 + 65536) * u64::from(settings.frames);
    // A video job writes only its encoded output. Its size depends on the footage.
    let required = if settings.format == Format::PngSequence {
        workspace
    } else {
        64 * 1024 * 1024
    };
    if fs2::available_space(parent).map_err(write_error)? < required {
        return Err(format!(
            "Render needs at least {:.0} MiB of free space at the destination.",
            required as f64 / 1048576.0
        ));
    }
    let mut active = state.active.lock().map_err(write_error)?;
    if !active.is_empty() {
        return Err("An export is already running.".into());
    }
    let id = settings.id.clone();
    let job = RenderJob::new(settings, &state.binary("ffmpeg"))?;
    let child = job.video.as_ref().map(|video| Arc::clone(&video.child));
    active.insert(
        id,
        Entry {
            cancelled: Arc::new(AtomicBool::new(false)),
            job: Arc::new(Mutex::new(Some(job))),
            child,
            finishing: false,
        },
    );
    Ok(())
}

impl RenderJob {
    fn new(settings: RenderSettings, encoder: &Path) -> Result<Self, String> {
        let directory = tempfile::Builder::new()
            .prefix(".boreal-render-")
            .tempdir_in(
                settings
                    .destination
                    .parent()
                    .ok_or("Missing export directory.")?,
            )
            .map_err(write_error)?;
        let video = if settings.format == Format::PngSequence {
            None
        } else {
            Some(Video::start(encoder, directory.path(), &settings)?)
        };
        Ok(Self {
            settings,
            directory,
            next_frame: 0,
            video,
        })
    }

    fn push(&mut self, frame: u32, bytes: &[u8]) -> Result<(), String> {
        if frame != self.next_frame
            || frame >= self.settings.frames
            || bytes.len() < 24
            || bytes.len() > 250_000_000
            || !bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR")
            || u32::from_be_bytes(bytes[16..20].try_into().unwrap()) != self.settings.width
            || u32::from_be_bytes(bytes[20..24].try_into().unwrap()) != self.settings.height
        {
            return Err("The frame index or PNG dimensions are invalid.".into());
        }
        if let Some(video) = &mut self.video {
            let input = video
                .input
                .as_mut()
                .ok_or("FFmpeg input has already closed.")?;
            if let Err(error) = input.write_all(bytes) {
                return Err(video.error(format!("Could not stream a frame to FFmpeg: {error}")));
            }
        } else {
            let path = self.directory.path().join(format!("frame_{frame:06}.png"));
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(path)
                .and_then(|mut file| file.write_all(bytes))
                .map_err(write_error)?;
        }
        self.next_frame += 1;
        Ok(())
    }
}

#[tauri::command]
pub async fn push_frame(request: Request<'_>, state: State<'_, RenderJobs>) -> Result<(), String> {
    let header = |key| {
        request
            .headers()
            .get(key)
            .and_then(|value| value.to_str().ok())
            .ok_or("Missing frame metadata.")
    };
    let id = header("frame-job")?;
    let frame: u32 = header("frame-index")?.parse().map_err(write_error)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected PNG bytes.".into());
    };
    if bytes.len() > 250_000_000 {
        return Err("The frame exceeds the PNG size limit.".into());
    }
    let (job, cancelled) = {
        let active = state.active.lock().map_err(write_error)?;
        let entry = active
            .get(id)
            .filter(|entry| !entry.finishing)
            .ok_or("Render is not accepting frames.")?;
        (Arc::clone(&entry.job), Arc::clone(&entry.cancelled))
    };
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut job = job.lock().map_err(write_error)?;
        if cancelled.load(Ordering::Acquire) {
            return Err("Render cancelled.".into());
        }
        job.as_mut()
            .ok_or("Render is not accepting frames.")?
            .push(frame, &bytes)
    })
    .await
    .map_err(write_error)?
}

#[tauri::command]
pub fn cancel_render(id: String, state: State<'_, RenderJobs>) -> Result<(), String> {
    let mut jobs = state.active.lock().map_err(write_error)?;
    if let Some(entry) = jobs.get(&id) {
        entry.cancelled.store(true, Ordering::Release);
        if let Some(child) = &entry.child {
            let _ = child.lock().map_err(write_error)?.kill();
        }
        if !entry.finishing {
            jobs.remove(&id);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn finish_render(id: String, state: State<'_, RenderJobs>) -> Result<(), String> {
    let probe = state.binary("ffprobe");
    let shared = Arc::clone(&state.active);
    let (job, cancelled) = {
        let mut active = shared.lock().map_err(write_error)?;
        let entry = active
            .get_mut(&id)
            .filter(|entry| !entry.finishing)
            .ok_or("Render is missing or already finalizing.")?;
        entry.finishing = true;
        (Arc::clone(&entry.job), Arc::clone(&entry.cancelled))
    };
    tauri::async_runtime::spawn_blocking(move || {
        let result = (|| {
            let job = job
                .lock()
                .map_err(write_error)?
                .take()
                .ok_or("Render is missing.")?;
            finalize(job, &probe, &cancelled)
        })();
        shared.lock().map_err(write_error)?.remove(&id);
        result
    })
    .await
    .map_err(write_error)?
}

impl Video {
    fn start(encoder: &Path, directory: &Path, settings: &RenderSettings) -> Result<Self, String> {
        let rate = format!("{}/{}", settings.numerator, settings.denominator);
        let suffix = if settings.format == Format::Prores4444 {
            "mov"
        } else {
            "mp4"
        };
        let output = directory.join(format!("result.{suffix}"));
        let log = directory.join("encoder.log");
        let mut process = command(encoder);
        process.args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "image2pipe",
            "-framerate",
            &rate,
            "-c:v",
            "png",
            "-i",
            "pipe:0",
        ]);
        if settings.format == Format::Prores4444 {
            process.args([
                "-c:v",
                "prores_ks",
                "-profile:v",
                "4",
                "-pix_fmt",
                "yuva444p10le",
                "-alpha_bits",
                "16",
            ]);
        } else {
            process.args([
                "-c:v",
                "libx264",
                "-crf",
                "18",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
            ]);
        }
        let mut child = process
            .arg(&output)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(File::create(&log).map_err(write_error)?)
            .spawn()
            .map_err(|error| format!("Could not start FFmpeg: {error}"))?;
        let input = child.stdin.take();
        Ok(Self {
            input,
            child: Arc::new(Mutex::new(child)),
            output,
            log,
        })
    }

    fn error(&self, message: String) -> String {
        let mut details = String::new();
        if let Ok(file) = File::open(&self.log) {
            let _ = file.take(6000).read_to_string(&mut details);
        }
        format!("{message} {details}")
    }

    fn finish(&mut self, cancelled: &AtomicBool) -> Result<(), String> {
        self.input.take(); // EOF lets FFmpeg flush its encoder and container.
        while !cancelled.load(Ordering::Acquire) {
            if let Some(status) = self
                .child
                .lock()
                .map_err(write_error)?
                .try_wait()
                .map_err(write_error)?
            {
                return if status.success() {
                    Ok(())
                } else {
                    Err(self.error(format!("FFmpeg exited with {status}.")))
                };
            }
            thread::sleep(Duration::from_millis(60));
        }
        Err("Render cancelled.".into())
    }
}

fn finalize(mut job: RenderJob, probe: &Path, cancelled: &AtomicBool) -> Result<(), String> {
    let settings = &job.settings;
    if job.next_frame != settings.frames {
        return Err("Render is missing frames.".into());
    }
    if cancelled.load(Ordering::Acquire) {
        return Err("Render cancelled.".into());
    }
    let source = if let Some(video) = &mut job.video {
        video.finish(cancelled)?;
        validate_video(probe, &video.output, settings)?;
        &video.output
    } else {
        fs::write(job.directory.path().join("sequence.json"), serde_json::to_string_pretty(&serde_json::json!({
            "firstFrame": settings.first_frame, "frameCount": settings.frames, "width": settings.width, "height": settings.height,
            "frameRate": { "numerator": settings.numerator, "denominator": settings.denominator },
            "alpha": "straight, where present"
        })).map_err(write_error)?).map_err(write_error)?;
        job.directory.path()
    };
    if cancelled.load(Ordering::Acquire) {
        return Err("Render cancelled.".into());
    }
    publish(source, &settings.destination, cancelled).map_err(|error| {
        if error.kind() == io::ErrorKind::AlreadyExists {
            "The destination already exists. Choose a new name.".into()
        } else {
            format!("Could not publish the render at the destination: {error}")
        }
    })
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn publish(source: &Path, destination: &Path, cancelled: &AtomicBool) -> io::Result<()> {
    use rustix::fs::{renameat_with, RenameFlags, CWD};
    match renameat_with(CWD, source, CWD, destination, RenameFlags::NOREPLACE) {
        Ok(()) => Ok(()),
        Err(error)
            if error == rustix::io::Errno::NOTSUP
                || error == rustix::io::Errno::OPNOTSUPP
                || (cfg!(target_os = "linux") && error == rustix::io::Errno::INVAL) =>
        {
            publish_without_exclusive_rename(source, destination, cancelled)
        }
        Err(error) => Err(error.into()),
    }
}

// Some volumes, including macOS exFAT, only offer an overwriting rename.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn publish_without_exclusive_rename(
    source: &Path,
    destination: &Path,
    cancelled: &AtomicBool,
) -> io::Result<()> {
    if !source.is_dir() {
        return copy_new_file(source, destination, cancelled);
    }
    fs::create_dir(destination)?;
    let mut published = Vec::new();
    let result = (|| {
        for entry in fs::read_dir(source)? {
            let entry = entry?;
            let output = destination.join(entry.file_name());
            copy_new_file(&entry.path(), &output, cancelled)?;
            published.push(output);
            // Keep temporary disk usage bounded by the size of one frame.
            fs::remove_file(entry.path())?;
        }
        Ok(())
    })();
    if result.is_err() {
        for path in published {
            let _ = fs::remove_file(path);
        }
        let _ = fs::remove_dir(destination);
    }
    result
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn copy_new_file(source: &Path, destination: &Path, cancelled: &AtomicBool) -> io::Result<()> {
    let mut source = File::open(source)?;
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)?;
    let result = (|| {
        let mut buffer = vec![0_u8; 1024 * 1024];
        loop {
            if cancelled.load(Ordering::Acquire) {
                return Err(io::Error::new(
                    io::ErrorKind::Interrupted,
                    "Render cancelled.",
                ));
            }
            let read = source.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            output.write_all(&buffer[..read])?;
        }
        output.sync_all()
    })();
    drop(output);
    if result.is_err() {
        let _ = fs::remove_file(destination);
    }
    result
}

#[cfg(windows)]
fn publish(source: &Path, destination: &Path, _cancelled: &AtomicBool) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileW;
    let wide = |path: &Path| -> io::Result<Vec<u16>> {
        let mut path: Vec<_> = path.as_os_str().encode_wide().collect();
        if path.contains(&0) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        path.push(0);
        Ok(path)
    };
    let source = wide(source)?;
    let destination = wide(destination)?;
    // MoveFileW fails if the destination exists. Both buffers are NUL-terminated.
    if unsafe { MoveFileW(source.as_ptr(), destination.as_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn validate_video(binary: &Path, path: &Path, settings: &RenderSettings) -> Result<(), String> {
    let result = command(binary)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_streams",
            "-of",
            "json",
        ])
        .arg(path)
        .output()
        .map_err(write_error)?;
    if !result.status.success() {
        return Err(format!(
            "ffprobe: {}",
            String::from_utf8_lossy(&result.stderr)
        ));
    }
    let json: Value = serde_json::from_slice(&result.stdout).map_err(write_error)?;
    let stream = &json["streams"][0];
    let expected_codec = if settings.format == Format::Prores4444 {
        "prores"
    } else {
        "h264"
    };
    let rate = stream["avg_frame_rate"]
        .as_str()
        .and_then(|text| text.split_once('/'))
        .and_then(|(n, d)| Some((n.parse::<u64>().ok()?, d.parse::<u64>().ok()?)));
    let frame_count = stream["nb_frames"]
        .as_str()
        .and_then(|text| text.parse::<u32>().ok());
    let duration = stream["duration"]
        .as_str()
        .and_then(|text| text.parse::<f64>().ok());
    let expected_seconds = f64::from(settings.frames) * f64::from(settings.denominator)
        / f64::from(settings.numerator);
    if stream["width"].as_u64() != Some(settings.width.into())
        || stream["height"].as_u64() != Some(settings.height.into())
        || stream["codec_name"].as_str() != Some(expected_codec)
        || frame_count != Some(settings.frames)
        || !duration.is_some_and(|seconds| (seconds - expected_seconds).abs() < 0.001)
        || !rate.is_some_and(|(n, d)| {
            n * u64::from(settings.denominator) == d * u64::from(settings.numerator)
        })
        || (settings.format == Format::Prores4444
            && !stream["pix_fmt"]
                .as_str()
                .is_some_and(|value| value.starts_with("yuva")))
    {
        return Err(format!(
            "ffprobe output did not match render settings: {stream}"
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(root: &Path, format: Format, name: &str) -> RenderJob {
        let settings = RenderSettings {
            id: "test".into(),
            destination: root.join(name),
            format,
            width: 64,
            height: 64,
            numerator: 24000,
            denominator: 1001,
            frames: 3,
            first_frame: 12,
        };
        let mut job = RenderJob::new(settings, &RenderJobs::new(None).binary("ffmpeg")).unwrap();
        let mut image = Vec::new();
        let mut encoder = png::Encoder::new(&mut image, 64, 64);
        encoder.set_color(png::ColorType::Rgba);
        let mut writer = encoder.write_header().unwrap();
        let bytes: Vec<u8> = (0..4096)
            .flat_map(|index| {
                if index % 64 < 32 {
                    [0, 0, 0, 0]
                } else {
                    [240, 160, 80, 255]
                }
            })
            .collect();
        writer.write_image_data(&bytes).unwrap();
        writer.finish().unwrap();
        for frame in 0..3 {
            job.push(frame, &image).unwrap();
        }
        job
    }

    #[test]
    fn sequence_publishes_ordered_frames_and_timing() {
        let location = tempfile::tempdir().unwrap();
        let job = fixture(location.path(), Format::PngSequence, "test.png-sequence");
        let target = job.settings.destination.clone();
        finalize(job, Path::new("ffprobe"), &AtomicBool::new(false)).unwrap();
        assert!(target.join("frame_000002.png").is_file());
        assert!(!target.join("frame_000003.png").exists());
        let metadata: Value =
            serde_json::from_slice(&fs::read(target.join("sequence.json")).unwrap()).unwrap();
        assert_eq!(metadata["firstFrame"], 12);
        assert_eq!(metadata["frameRate"]["denominator"], 1001);
    }

    #[test]
    fn cancelled_and_incomplete_jobs_leave_no_output() {
        let location = tempfile::tempdir().unwrap();
        let mut job = fixture(location.path(), Format::PngSequence, "test.png-sequence");
        let directory = job.directory.path().to_owned();
        let destination = job.settings.destination.clone();
        job.next_frame = 2;
        let probe = Path::new("ffprobe");
        assert!(finalize(job, probe, &AtomicBool::new(false)).is_err());
        assert!(!directory.exists());
        let job = fixture(location.path(), Format::PngSequence, "test.png-sequence");
        let directory = job.directory.path().to_owned();
        assert!(finalize(job, probe, &AtomicBool::new(true)).is_err());
        assert!(!destination.exists() && !directory.exists());
    }

    #[test]
    fn publishing_does_not_replace_an_existing_file_or_directory() {
        let location = tempfile::tempdir().unwrap();
        let source = location.path().join("staged.mov");
        let target = location.path().join("finished.mov");
        fs::write(&source, b"new output").unwrap();
        fs::write(&target, b"existing output").unwrap();
        assert!(publish(&source, &target, &AtomicBool::new(false)).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"existing output");
        assert_eq!(fs::read(&source).unwrap(), b"new output");

        let job = fixture(location.path(), Format::PngSequence, "test.png-sequence");
        fs::create_dir(&job.settings.destination).unwrap();
        let destination = job.settings.destination.clone();
        assert!(finalize(job, Path::new("ffprobe"), &AtomicBool::new(false)).is_err());
        assert_eq!(fs::read_dir(destination).unwrap().count(), 0);
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn fallback_copies_without_clobbering_and_removes_cancelled_output() {
        let location = tempfile::tempdir().unwrap();
        let source = location.path().join("source.mov");
        let output = location.path().join("output.mov");
        fs::write(&source, b"encoded video").unwrap();
        assert!(
            publish_without_exclusive_rename(&source, &output, &AtomicBool::new(true)).is_err()
        );
        assert!(!output.exists());
        publish_without_exclusive_rename(&source, &output, &AtomicBool::new(false)).unwrap();
        assert_eq!(fs::read(&output).unwrap(), b"encoded video");
        assert!(
            publish_without_exclusive_rename(&source, &output, &AtomicBool::new(false)).is_err()
        );
    }

    #[test]
    #[ignore = "requires local ffmpeg and ffprobe with prores_ks and libx264"]
    fn ffmpeg_exports_and_preserves_prores_alpha() {
        let location = tempfile::tempdir().unwrap();
        let jobs = RenderJobs::new(None);
        let ffmpeg = jobs.binary("ffmpeg");
        let ffprobe = jobs.binary("ffprobe");
        for (format, name) in [(Format::Prores4444, "test.mov"), (Format::H264, "test.mp4")] {
            let job = fixture(location.path(), format, name);
            assert!(!job.directory.path().join("frame_000000.png").exists());
            finalize(job, &ffprobe, &AtomicBool::new(false)).unwrap();
        }
        let output = command(&ffmpeg)
            .args(["-v", "error", "-i"])
            .arg(location.path().join("test.mov"))
            .args([
                "-vf",
                "alphaextract",
                "-frames:v",
                "1",
                "-pix_fmt",
                "gray",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(output.stdout.len(), 4096);
        assert_eq!(output.stdout[0], 0);
        assert_eq!(output.stdout[63], 255);
    }
}
