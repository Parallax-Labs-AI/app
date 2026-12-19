use anyhow::{bail, ensure, Context, Result};
use futures_util::StreamExt;
use reqwest::Client;
use std::{
    fs,
    path::{Path, PathBuf},
};
use tokio_util::sync::CancellationToken;

use crate::transfer::Progress;

pub fn piper_dir(root: &Path) -> PathBuf {
    root.join("piper")
}

pub fn binary_path(root: &Path) -> PathBuf {
    let dir = piper_dir(root);
    if cfg!(target_os = "windows") {
        // Piper on Windows extracts into a nested directory
        let direct = dir.join("piper.exe");
        if direct.is_file() {
            direct
        } else {
            // Search for piper.exe in subdirectories
            find_binary(&dir, "piper.exe").unwrap_or(direct)
        }
    } else if cfg!(target_os = "macos") {
        dir.join("piper")
    } else {
        dir.join("piper")
    }
}

fn find_binary(dir: &Path, name: &str) -> Option<PathBuf> {
    if dir.is_dir() {
        for entry in fs::read_dir(dir).ok()? {
            let entry = entry.ok()?;
            let path = entry.path();
            if path.is_dir() {
                if let Some(found) = find_binary(&path, name) {
                    return Some(found);
                }
            } else if path.file_name().is_some_and(|n| n == name) {
                return Some(path);
            }
        }
    }
    None
}

pub fn models_dir(root: &Path) -> PathBuf {
    piper_dir(root).join("voices")
}

/// Available Piper voices. Format: (name, file, size_bytes)
pub const VOICES: &[(&str, &str, u64)] = &[
    ("en_US-lessac-medium", "en_US-lessac-medium.onnx", 63_000_000),
    ("en_US-ryan-high", "en_US-ryan-high.onnx", 110_000_000),
    ("en_GB-alan-medium", "en_GB-alan-medium.onnx", 63_000_000),
];

pub const DEFAULT_VOICE: &str = "en_US-lessac-medium";

pub fn voice_path(root: &Path, voice_name: &str) -> Option<PathBuf> {
    let (_, file, _) = VOICES.iter().find(|(n, _, _)| *n == voice_name)?;
    let path = models_dir(root).join(file);
    path.is_file().then_some(path)
}

pub fn is_installed(root: &Path) -> bool {
    binary_path(root).is_file() && voice_path(root, DEFAULT_VOICE).is_some()
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PiperStatus {
    pub binary_installed: bool,
    pub voice_installed: bool,
    pub voice_name: String,
    pub binary_path: String,
}

pub fn status(root: &Path) -> PiperStatus {
    let binary = binary_path(root);
    let voice = voice_path(root, DEFAULT_VOICE);
    PiperStatus {
        binary_installed: binary.is_file(),
        voice_installed: voice.is_some(),
        voice_name: DEFAULT_VOICE.to_string(),
        binary_path: binary.to_string_lossy().to_string(),
    }
}

/// Find the Windows x64 Piper binary asset.
async fn find_binary_asset(client: &Client) -> Result<(String, String, u64)> {
    let releases: Vec<serde_json::Value> = client
        .get("https://api.github.com/repos/rhasspy/piper/releases?per_page=5")
        .header("User-Agent", "parallax-app")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;

    for release in &releases {
        let tag = release["tag_name"].as_str().unwrap_or_default();
        if let Some(assets) = release["assets"].as_array() {
            for asset in assets {
                let name = asset["name"].as_str().unwrap_or_default().to_lowercase();
                if name.contains("windows")
                    && name.contains("amd64")
                    && name.ends_with(".zip")
                {
                    return Ok((
                        tag.to_string(),
                        asset["browser_download_url"]
                            .as_str()
                            .context("Missing download URL")?
                            .to_string(),
                        asset["size"].as_u64().unwrap_or(0),
                    ));
                }
            }
        }
    }

    bail!("No Windows Piper binary found.")
}

/// Download and install Piper binary + voice model.
pub async fn install(
    client: &Client,
    root: &Path,
    voice_name: &str,
    cancel: &CancellationToken,
    report: impl Fn(Progress),
) -> Result<()> {
    let dir = piper_dir(root);
    let voices = models_dir(root);
    fs::create_dir_all(&voices)?;

    let (_, voice_file, voice_size) = VOICES
        .iter()
        .find(|(n, _, _)| *n == voice_name)
        .context("Unknown Piper voice.")?;

    async fn download(
        client: &Client,
        url: &str,
        dest: &Path,
        total: u64,
        cancel: &CancellationToken,
        report: &impl Fn(Progress),
    ) -> Result<()> {
        ensure!(!cancel.is_cancelled(), "Download stopped.");
        let response = client
            .get(url)
            .send()
            .await?
            .error_for_status()?;
        let mut file = tokio::fs::File::create(dest).await?;
        let mut downloaded = 0u64;
        let mut stream = response.bytes_stream();
        use tokio::io::AsyncWriteExt;
        while let Some(chunk) = stream.next().await {
            ensure!(!cancel.is_cancelled(), "Download stopped.");
            let chunk = chunk?;
            file.write_all(&chunk).await?;
            downloaded += chunk.len() as u64;
            report(Progress {
                phase: "downloading",
                bytes: downloaded,
                total,
                speed: None,
                eta: None,
            });
        }
        Ok(())
    }

    // 1. Download Piper binary
    if !binary_path(root).is_file() {
        let (tag, url, size) = find_binary_asset(client).await?;
        let zip_path = dir.join("piper-bin.zip");
        download(client, &url, &zip_path, size, cancel, &report).await?;

        report(Progress::phase("extracting", size, size));
        let extract_dir = dir.join("extract");
        if extract_dir.exists() {
            fs::remove_dir_all(&extract_dir)?;
        }
        fs::create_dir_all(&extract_dir)?;
        let file = fs::File::open(&zip_path)?;
        let mut zip_archive = zip::ZipArchive::new(file)?;
        zip_archive.extract(&extract_dir)?;

        // Copy all extracted files to the piper dir (preserving structure)
        for entry in walkdir(&extract_dir)? {
            let relative = entry.strip_prefix(&extract_dir)?;
            let dest = dir.join(relative);
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::copy(&entry, &dest)?;
        }

        fs::remove_file(&zip_path)?;
        fs::remove_dir_all(&extract_dir)?;
        fs::write(dir.join(".release"), tag)?;
    }

    // 2. Download voice model
    if voice_path(root, voice_name).is_none() {
        // Voice models are hosted on HuggingFace
        // URL format: {lang}/{lang}_{region}/{name}/{quality}/{file}.onnx
        // e.g. en/en_US/lessac/medium/en_US-lessac-medium.onnx
        let (lang, region, name, quality) = parse_voice_name(voice_name);
        let url = format!(
            "https://huggingface.co/rhasspy/piper-voices/resolve/main/{lang}/{lang}_{region}/{name}/{quality}/{voice_file}"
        );
        let dest = voices.join(voice_file);
        let part = voices.join(format!("{voice_file}.part"));
        download(client, &url, &part, *voice_size, cancel, &report).await?;
        if dest.exists() {
            fs::remove_file(&dest)?;
        }
        fs::rename(&part, &dest)?;
    }

    Ok(())
}

/// Parse a voice name like "en_US-lessac-medium" into (lang, region, name, quality).
fn parse_voice_name(voice_name: &str) -> (&str, &str, &str, &str) {
    // Format: {lang}_{region}-{name}-{quality}
    // e.g. "en_US-lessac-medium" -> ("en", "US", "lessac", "medium")
    let parts: Vec<&str> = voice_name.split(['_', '-']).collect();
    if parts.len() >= 4 {
        (
            parts[0],
            parts[1],
            parts[2],
            &voice_name[parts[0].len() + parts[1].len() + parts[2].len() + 3..],
        )
    } else {
        ("en", "US", "lessac", "medium")
    }
}

fn walkdir(dir: &Path) -> Result<Vec<PathBuf>> {
    let mut result = Vec::new();
    if dir.is_dir() {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let path = entry.path();
            if path.is_dir() {
                result.extend(walkdir(&path)?);
            } else {
                result.push(path);
            }
        }
    }
    Ok(result)
}

/// Remove Piper installation.
pub fn uninstall(root: &Path) -> Result<()> {
    let dir = piper_dir(root);
    if dir.exists() {
        fs::remove_dir_all(&dir)?;
    }
    Ok(())
}
