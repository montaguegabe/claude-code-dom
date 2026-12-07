//! The folders sessions were last started in, newest first.

use std::fs;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

const KEPT: usize = 8;

fn file(app: &AppHandle) -> tauri::Result<PathBuf> {
    Ok(app.path().app_config_dir()?.join("recent.json"))
}

/// The remembered folders that still exist.
pub fn list(app: &AppHandle) -> tauri::Result<Vec<String>> {
    let file = file(app)?;
    if !file.exists() {
        return Ok(Vec::new());
    }
    let folders: Vec<String> = serde_json::from_slice(&fs::read(file)?)?;
    Ok(folders.into_iter().filter(|folder| Path::new(folder).is_dir()).collect())
}

pub fn remember(app: &AppHandle, folder: &str) -> tauri::Result<()> {
    let mut folders = list(app)?;
    folders.retain(|known| known != folder);
    folders.insert(0, folder.to_string());
    folders.truncate(KEPT);
    let file = file(app)?;
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(file, serde_json::to_vec_pretty(&folders)?)?;
    Ok(())
}
