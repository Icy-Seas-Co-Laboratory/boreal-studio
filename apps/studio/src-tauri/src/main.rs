#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod export;

use export::RenderJobs;
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::{ipc::Request, Manager};
use tempfile::NamedTempFile;

const PROJECT_LIMIT: u64 = 50 * 1024 * 1024;
const IMPORT_LIMIT: u64 = 20 * 1024 * 1024;

fn write_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn check_destination(path: &Path, extension: &str) -> Result<(), String> {
    if !path.is_absolute()
        || !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
        || !path.parent().is_some_and(Path::is_dir)
    {
        return Err(format!(
            "Select an existing folder and use a .{extension} filename."
        ));
    }
    Ok(())
}

#[tauri::command]
async fn read_project(path: PathBuf) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        check_destination(&path, "boreal")?;
        read_text_file(path, PROJECT_LIMIT, "Project")
    })
    .await
    .map_err(write_error)?
}

#[tauri::command]
async fn read_geography(path: PathBuf) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let extension = ["geojson", "json", "csv"]
            .into_iter()
            .find(|extension| {
                path.extension()
                    .is_some_and(|actual| actual.eq_ignore_ascii_case(extension))
            })
            .ok_or("Choose a GeoJSON or CSV file.")?;
        check_destination(&path, extension)?;
        read_text_file(path, IMPORT_LIMIT, "Geographic asset")
    })
    .await
    .map_err(write_error)?
}

fn read_text_file(path: PathBuf, limit: u64, description: &str) -> Result<String, String> {
    if !fs::metadata(&path).map_err(write_error)?.is_file() {
        return Err("Choose a regular file.".into());
    }
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(write_error)?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(write_error)?;
    if bytes.len() as u64 > limit {
        return Err(format!(
            "{description} exceeds the {} MiB size limit.",
            limit / 1048576
        ));
    }
    String::from_utf8(bytes).map_err(|_| format!("{description} must be UTF-8."))
}

#[tauri::command]
fn write_project(request: Request<'_>) -> Result<(), String> {
    write_file(request, "boreal", PROJECT_LIMIT)
}

#[tauri::command]
fn write_png(request: Request<'_>) -> Result<(), String> {
    write_file(request, "png", 250_000_000)
}

fn write_file(request: Request<'_>, extension: &str, limit: u64) -> Result<(), String> {
    let path: PathBuf = serde_json::from_str(
        request
            .headers()
            .get("project-path")
            .and_then(|value| value.to_str().ok())
            .ok_or("Project destination is required.")?,
    )
    .map_err(write_error)?;
    check_destination(&path, extension)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Project body must contain file bytes.".into());
    };
    if bytes.len() as u64 > limit {
        return Err("File exceeds the size limit.".into());
    }
    let mut temporary = NamedTempFile::new_in(path.parent().unwrap()).map_err(write_error)?;
    temporary.write_all(bytes).map_err(write_error)?;
    temporary.as_file().sync_all().map_err(write_error)?;
    temporary.persist(path).map_err(write_error)?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            app.manage(RenderJobs::new(app.path().resource_dir().ok()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_project,
            read_geography,
            write_project,
            write_png,
            export::encoder_status,
            export::start_render,
            export::push_frame,
            export::finish_render,
            export::cancel_render
        ])
        .run(tauri::generate_context!())
        .expect("Boreal Studio could not start");
}
