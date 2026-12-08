use crate::{check_destination, write_error};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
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
    directory: TempDir,
    next_frame: u32,
}

struct Entry {
    cancelled: Arc<AtomicBool>,
    job: Option<RenderJob>,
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
    let required = if settings.format == Format::PngSequence {
        workspace
    } else {
        workspace * 2
    };
    if fs2::available_space(parent).map_err(write_error)? < required {
        return Err(format!(
            "Render preflight requires {:.1} GiB of free workspace.",
            required as f64 / 1073741824.0
        ));
    }
    let mut active = state.active.lock().map_err(write_error)?;
    if !active.is_empty() {
        return Err("An export is already running.".into());
    }
    let directory = tempfile::Builder::new()
        .prefix(".boreal-render-")
        .tempdir_in(parent)
        .map_err(write_error)?;
    active.insert(
        settings.id.clone(),
        Entry {
            cancelled: Arc::new(AtomicBool::new(false)),
            job: Some(RenderJob {
                settings,
                directory,
                next_frame: 0,
            }),
        },
    );
    Ok(())
}

#[tauri::command]
pub fn push_frame(request: Request<'_>, state: State<'_, RenderJobs>) -> Result<(), String> {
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
    let mut active = state.active.lock().map_err(write_error)?;
    let job = active
        .get_mut(id)
        .and_then(|entry| entry.job.as_mut())
        .ok_or("Render is not accepting frames.")?;
    if frame != job.next_frame
        || frame >= job.settings.frames
        || bytes.len() < 24
        || bytes.len() > 250_000_000
        || !bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR")
        || u32::from_be_bytes(bytes[16..20].try_into().unwrap()) != job.settings.width
        || u32::from_be_bytes(bytes[20..24].try_into().unwrap()) != job.settings.height
    {
        return Err("The frame index or PNG dimensions are invalid.".into());
    }
    let path = job.directory.path().join(format!("frame_{frame:06}.png"));
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(write_error)?
        .write_all(bytes)
        .map_err(write_error)?;
    job.next_frame += 1;
    Ok(())
}

#[tauri::command]
pub fn cancel_render(id: String, state: State<'_, RenderJobs>) -> Result<(), String> {
    let mut jobs = state.active.lock().map_err(write_error)?;
    if let Some(entry) = jobs.get(&id) {
        entry.cancelled.store(true, Ordering::Release);
        if entry.job.is_some() {
            jobs.remove(&id);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn finish_render(id: String, state: State<'_, RenderJobs>) -> Result<(), String> {
    let encoder = state.binary("ffmpeg");
    let probe = state.binary("ffprobe");
    let shared = Arc::clone(&state.active);
    let (job, cancelled) = {
        let mut active = shared.lock().map_err(write_error)?;
        let entry = active.get_mut(&id).ok_or("Render job is missing.")?;
        let job = entry.job.take().ok_or("Render is already encoding.")?;
        (job, Arc::clone(&entry.cancelled))
    };
    tauri::async_runtime::spawn_blocking(move || {
        let result = finalize(job, &encoder, &probe, &cancelled);
        shared.lock().map_err(write_error)?.remove(&id);
        result
    })
    .await
    .map_err(write_error)?
}

fn finalize(
    job: RenderJob,
    encoder: &Path,
    probe: &Path,
    cancelled: &AtomicBool,
) -> Result<(), String> {
    let settings = &job.settings;
    if job.next_frame != settings.frames {
        return Err("Render is missing frames.".into());
    }
    if cancelled.load(Ordering::Acquire) {
        return Err("Render cancelled.".into());
    }
    if settings.format == Format::PngSequence {
        fs::write(job.directory.path().join("sequence.json"), serde_json::to_string_pretty(&serde_json::json!({
            "firstFrame": settings.first_frame, "frameCount": settings.frames, "width": settings.width, "height": settings.height,
            "frameRate": { "numerator": settings.numerator, "denominator": settings.denominator },
            "alpha": "straight, where present"
        })).map_err(write_error)?).map_err(write_error)?;
        return fs::rename(job.directory.path(), &settings.destination).map_err(write_error);
    }
    let rate = format!("{}/{}", settings.numerator, settings.denominator);
    let suffix = if settings.format == Format::Prores4444 {
        "mov"
    } else {
        "mp4"
    };
    let output = job.directory.path().join(format!("result.{suffix}"));
    let log = job.directory.path().join("encoder.log");
    let mut process = command(encoder);
    process.current_dir(job.directory.path()).args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-framerate",
        &rate,
        "-i",
        "frame_%06d.png",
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
        .stdout(Stdio::null())
        .stderr(File::create(&log).map_err(write_error)?)
        .spawn()
        .map_err(|err| format!("Could not start FFmpeg: {err}"))?;
    while !cancelled.load(Ordering::Acquire) {
        if let Some(status) = child.try_wait().map_err(write_error)? {
            if !status.success() {
                let mut details = String::new();
                if let Ok(file) = File::open(log) {
                    let _ = file.take(6000).read_to_string(&mut details);
                }
                return Err(format!("FFmpeg exited with {status}. {details}"));
            }
            validate_video(probe, &output, settings)?;
            if cancelled.load(Ordering::Acquire) {
                return Err("Render cancelled.".into());
            }
            return fs::hard_link(output, &settings.destination).map_err(write_error);
        }
        thread::sleep(Duration::from_millis(80));
    }
    let _ = child.kill();
    let _ = child.wait();
    Err("Render cancelled.".into())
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
        let directory = tempfile::tempdir_in(root).unwrap();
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
        for frame in 0..settings.frames {
            let file =
                File::create(directory.path().join(format!("frame_{frame:06}.png"))).unwrap();
            let mut encoder = png::Encoder::new(file, settings.width, settings.height);
            encoder.set_color(png::ColorType::Rgba);
            let mut png = encoder.write_header().unwrap();
            let bytes: Vec<u8> = (0..4096)
                .flat_map(|index| {
                    if index % 64 < 32 {
                        [0, 0, 0, 0]
                    } else {
                        [240, 160, 80, 255]
                    }
                })
                .collect();
            png.write_image_data(&bytes).unwrap();
        }
        RenderJob {
            settings,
            directory,
            next_frame: 3,
        }
    }

    #[test]
    fn sequence_publishes_ordered_frames_and_timing() {
        let location = tempfile::tempdir().unwrap();
        let job = fixture(location.path(), Format::PngSequence, "test.png-sequence");
        let target = job.settings.destination.clone();
        finalize(
            job,
            Path::new("ffmpeg"),
            Path::new("ffprobe"),
            &AtomicBool::new(false),
        )
        .unwrap();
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
        let encoder = Path::new("ffmpeg");
        let probe = Path::new("ffprobe");
        assert!(finalize(job, encoder, probe, &AtomicBool::new(false)).is_err());
        assert!(!directory.exists());
        let job = fixture(location.path(), Format::PngSequence, "test.png-sequence");
        let directory = job.directory.path().to_owned();
        assert!(finalize(job, encoder, probe, &AtomicBool::new(true)).is_err());
        assert!(!destination.exists() && !directory.exists());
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
            finalize(job, &ffmpeg, &ffprobe, &AtomicBool::new(false)).unwrap();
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
