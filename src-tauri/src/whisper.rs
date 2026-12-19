use anyhow::{bail, ensure, Context, Result};
use futures_util::StreamExt;
use reqwest::Client;
use serde::Deserialize;
use std::{
    fs,
    path::{Path, PathBuf},
};
use tokio_util::sync::CancellationToken;

use crate::transfer::Progress;

#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    assets: Vec<GithubAsset>,
}

#[derive(Deserialize)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
    size: u64,
}

/// Whisper model info from HuggingFace
struct WhisperModel {
    name: &'static str,
    file: &'static str,
    size: u64,
    sha256: &'static str,
}

const MODELS: &[WhisperModel] = &[
    WhisperModel {
        name: "tiny.en",
        file: "ggml-tiny.en.bin",
        size: 75_000_000,
        sha256: "", // Will be verified by size only for now
    },
    WhisperModel {
        name: "base.en",
        file: "ggml-base.en.bin",
        size: 142_000_000,
        sha256: "",
    },
    WhisperModel {
        name: "small.en",
        file: "ggml-small.en.bin",
        size: 466_000_000,
        sha256: "",
    },
];

pub const DEFAULT_MODEL: &str = "base.en";

pub fn whisper_dir(root: &Path) -> PathBuf {
    root.join("whisper")
}

pub fn binary_path(root: &Path) -> PathBuf {
    let dir = whisper_dir(root);
    let name = if cfg!(target_os = "windows") { "whisper-cli.exe" } else { "whisper-cli" };
    // Check root first, then Release/ subfolder (whisper.cpp zips extract into Release/)
    let root_path = dir.join(name);
    if root_path.is_file() {
        root_path
    } else {
        dir.join("Release").join(name)
    }
}

pub fn models_dir(root: &Path) -> PathBuf {
    whisper_dir(root).join("models")
}

pub fn model_path(root: &Path, model_name: &str) -> Option<PathBuf> {
    let model = MODELS.iter().find(|m| m.name == model_name)?;
    let path = models_dir(root).join(model.file);
    path.is_file().then_some(path)
}

pub fn is_installed(root: &Path) -> bool {
    binary_path(root).is_file() && model_path(root, DEFAULT_MODEL).is_some()
}

pub fn status(root: &Path) -> WhisperStatus {
    let binary = binary_path(root);
    let model = model_path(root, DEFAULT_MODEL);
    WhisperStatus {
        binary_installed: binary.is_file(),
        model_installed: model.is_some(),
        model_name: DEFAULT_MODEL.to_string(),
        binary_path: binary.to_string_lossy().to_string(),
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WhisperStatus {
    pub binary_installed: bool,
    pub model_installed: bool,
    pub model_name: String,
    pub binary_path: String,
}

/// Find the Windows x64 binary asset in whisper.cpp releases.
/// Searches through recent releases to find one with pre-built Windows binaries.
async fn find_binary_asset(client: &Client) -> Result<(String, String, u64)> {
    let releases: Vec<GithubRelease> = client
        .get("https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=20")
        .header("User-Agent", "parallax-app")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;

    // Search through releases for the Windows x64 CPU binary.
    // The correct asset is named "whisper-bin-x64.zip" (no "win" prefix).
    // Must exclude: Win32 (32-bit), arm64, cuda, opencl, blas
    for release in &releases {
        for asset in &release.assets {
            let name = asset.name.to_lowercase();
            if name.ends_with(".zip")
                && name.contains("bin-x64")
                && !name.contains("win32")
                && !name.contains("arm64")
                && !name.contains("aarch64")
                && !name.contains("cuda")
                && !name.contains("opencl")
                && !name.contains("blas")
            {
                return Ok((
                    release.tag_name.clone(),
                    asset.browser_download_url.clone(),
                    asset.size,
                ));
            }
        }
    }

    // Fallback: any zip with "bin" and "x64" but not the wrong architectures
    for release in &releases {
        for asset in &release.assets {
            let name = asset.name.to_lowercase();
            if name.ends_with(".zip")
                && name.contains("bin")
                && name.contains("x64")
                && !name.contains("win32")
                && !name.contains("arm64")
                && !name.contains("aarch64")
                && !name.contains("cuda")
                && !name.contains("opencl")
                && !name.contains("blas")
            {
                return Ok((
                    release.tag_name.clone(),
                    asset.browser_download_url.clone(),
                    asset.size,
                ));
            }
        }
    }

    bail!("No Windows x64 binary found in any whisper.cpp release.")
}

/// Download and install whisper.cpp binary + model.
pub async fn install(
    client: &Client,
    root: &Path,
    model_name: &str,
    cancel: &CancellationToken,
    report: impl Fn(Progress),
) -> Result<()> {
    let dir = whisper_dir(root);
    let models = models_dir(root);
    fs::create_dir_all(&models)?;

    let model = MODELS
        .iter()
        .find(|m| m.name == model_name)
        .context("Unknown whisper model.")?;

    // Helper to download a file with progress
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

    // 1. Download whisper.cpp binary
    if !binary_path(root).is_file() {
        let (tag, url, size) = find_binary_asset(client).await?;
        let zip_path = dir.join("whisper-bin.zip");
        download(client, &url, &zip_path, size, cancel, &report).await?;

        // Extract the zip
        report(Progress::phase("extracting", size, size));
        let extract_dir = dir.join("extract");
        if extract_dir.exists() {
            fs::remove_dir_all(&extract_dir)?;
        }
        fs::create_dir_all(&extract_dir)?;
        let file = fs::File::open(&zip_path)?;
        let mut zip_archive = zip::ZipArchive::new(file)?;
        zip_archive.extract(&extract_dir)?;

        // Find whisper-cli in the extracted files
        let target_name = if cfg!(target_os = "windows") { "whisper-cli.exe" } else { "whisper-cli" };
        let mut found = None;
        for entry in walkdir(&extract_dir)? {
            if entry.file_name().is_some_and(|n| n.to_string_lossy() == target_name) {
                found = Some(entry.clone());
                break;
            }
        }
        let _cli = found.context("whisper-cli not found in extracted archive.")?;

        // Copy ALL files from the extracted directory to the whisper dir,
        // not just the .exe — whisper-cli needs companion DLLs on Windows.
        for entry in walkdir(&extract_dir)? {
            let relative = entry.strip_prefix(&extract_dir)?;
            let dest = dir.join(relative);
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::copy(&entry, &dest)?;
        }

        // Clean up
        fs::remove_file(&zip_path)?;
        fs::remove_dir_all(&extract_dir)?;
        fs::write(dir.join(".release"), tag)?;
    }

    // 2. Download whisper model
    if model_path(root, model_name).is_none() {
        let url = format!(
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/{}",
            model.file
        );
        let dest = models.join(model.file);
        let part = models.join(format!("{}.part", model.file));
        download(client, &url, &part, model.size, cancel, &report).await?;
        if dest.exists() {
            fs::remove_file(&dest)?;
        }
        fs::rename(&part, &dest)?;
    }

    Ok(())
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

/// Remove whisper installation.
pub fn uninstall(root: &Path) -> Result<()> {
    let dir = whisper_dir(root);
    if dir.exists() {
        fs::remove_dir_all(&dir)?;
    }
    Ok(())
}
