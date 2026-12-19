use crate::{
    catalog::sha_is_valid,
    hardware::Hardware,
    transfer::{self, Progress},
};
use anyhow::{bail, ensure, Context, Result};
use flate2::read::GzDecoder;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{self, Read},
    path::{Component, Path, PathBuf},
    sync::OnceLock,
};
use tokio_util::sync::CancellationToken;

#[derive(Deserialize)]
pub struct Manifest {
    pub release: String,
    pub targets: Vec<Target>,
}

/// GitHub API release info
#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    #[allow(dead_code)]
    prerelease: bool,
    assets: Vec<GithubAsset>,
}

#[derive(Deserialize)]
pub struct GithubAsset {
    name: String,
    size: u64,
    browser_download_url: String,
}

/// A dynamically-fetched asset for download
#[allow(dead_code)]
pub struct DynamicAsset {
    pub name: String,
    pub size: u64,
    pub url: String,
}

#[derive(Deserialize)]
pub struct Target {
    os: String,
    arch: String,
    pub backend: String,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    size: u64,
    sha256: String,
}

#[derive(Serialize)]
pub struct RuntimeInfo {
    pub release: String,
    pub suggested: Option<String>,
    pub installed: Vec<String>,
    pub previous: Vec<String>,
}

pub fn manifest() -> &'static Manifest {
    static MANIFEST: OnceLock<Manifest> = OnceLock::new();
    MANIFEST.get_or_init(|| {
        serde_json::from_str(include_str!("../data/runtime.json"))
            .expect("valid bundled runtime manifest")
    })
}

/// Fetch the latest llama.cpp release from GitHub (includes pre-releases).
/// Returns the tag name and the list of assets.
pub async fn fetch_latest_release(client: &Client) -> Result<(String, Vec<GithubAsset>)> {
    let releases: Vec<GithubRelease> = client
        .get("https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10")
        .header("User-Agent", "parallax-app")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    // Find the newest release by tag name (including pre-releases)
    let latest = releases
        .into_iter()
        .max_by(|a, b| {
            let na = a.tag_name.trim_start_matches('b').parse::<u32>().unwrap_or(0);
            let nb = b.tag_name.trim_start_matches('b').parse::<u32>().unwrap_or(0);
            na.cmp(&nb)
        })
        .context("No releases found on GitHub.")?;
    Ok((latest.tag_name, latest.assets))
}

/// Find the download asset for the given OS/arch from a release's assets.
/// Prefers the full runtime zip over CUDA-runtime-only zips.
pub fn find_asset_for_target<'a>(
    assets: &'a [GithubAsset],
    os: &str,
    arch: &str,
    backend: &str,
) -> Option<&'a GithubAsset> {
    let os_lower = os.to_lowercase();
    let arch_lower = arch.to_lowercase();
    let backend_lower = backend.to_lowercase();

    // First, find the full runtime zip (contains "llama-bin" but not "cudart")
    let full_runtime = assets.iter().find(|a| {
        let name = a.name.to_lowercase();
        let os_match = match os_lower.as_str() {
            "windows" => name.contains("win"),
            "macos" => name.contains("macos") || name.contains("darwin"),
            "linux" => name.contains("linux") || name.contains("ubuntu"),
            _ => false,
        };
        let arch_match = match arch_lower.as_str() {
            "x86_64" | "x64" => name.contains("x64") || name.contains("x86_64") || name.contains("amd64"),
            "aarch64" | "arm64" => name.contains("arm64") || name.contains("aarch64"),
            _ => false,
        };
        let backend_match = match backend_lower.as_str() {
            "cuda" => name.contains("cuda"),
            "vulkan" => name.contains("vulkan"),
            "metal" => name.contains("metal"),
            "cpu" => name.contains("cpu") || !name.contains("cuda") && !name.contains("vulkan") && !name.contains("metal"),
            _ => true,
        };
        os_match && arch_match && backend_match
            && name.contains("llama-bin")
            && !name.contains("cudart")
            && (name.ends_with(".zip") || name.ends_with(".tar.gz") || name.ends_with(".tar.bz2"))
    });

    full_runtime.or_else(|| {
        // Fallback: any non-cudart zip matching OS/arch AND backend
        assets.iter().find(|a| {
            let name = a.name.to_lowercase();
            let os_match = match os_lower.as_str() {
                "windows" => name.contains("win"),
                "macos" => name.contains("macos") || name.contains("darwin"),
                "linux" => name.contains("linux") || name.contains("ubuntu"),
                _ => false,
            };
            let arch_match = match arch_lower.as_str() {
                "x86_64" | "x64" => name.contains("x64") || name.contains("x86_64") || name.contains("amd64"),
                "aarch64" | "arm64" => name.contains("arm64") || name.contains("aarch64"),
                _ => false,
            };
            let backend_match = match backend_lower.as_str() {
                "cuda" => name.contains("cuda"),
                "vulkan" => name.contains("vulkan"),
                "metal" => name.contains("metal"),
                "cpu" => name.contains("cpu") || !name.contains("cuda") && !name.contains("vulkan") && !name.contains("metal"),
                _ => true,
            };
            os_match && arch_match && backend_match && !name.contains("cudart")
                && (name.ends_with(".zip") || name.ends_with(".tar.gz") || name.ends_with(".tar.bz2"))
        })
    })
}

/// Find the CUDA runtime zip for Windows CUDA builds.
/// Returns the cudart zip asset if one exists.
pub fn find_cudart_asset<'a>(assets: &'a [GithubAsset], os: &str, arch: &str) -> Option<&'a GithubAsset> {
    if os.to_lowercase() != "windows" {
        return None;
    }
    let arch_lower = arch.to_lowercase();
    assets.iter().find(|a| {
        let name = a.name.to_lowercase();
        let arch_match = match arch_lower.as_str() {
            "x86_64" | "x64" => name.contains("x64") || name.contains("x86_64") || name.contains("amd64"),
            "aarch64" | "arm64" => name.contains("arm64") || name.contains("aarch64"),
            _ => false,
        };
        arch_match && name.contains("cudart") && name.ends_with(".zip")
    })
}

pub fn select(
    hardware: &Hardware,
    preference: &str,
) -> Result<Vec<(&'static Target, &'static str)>> {
    let targets = &manifest().targets;
    let find = |backend: &str| {
        targets.iter().find(|target| {
            target.os == hardware.os && target.arch == hardware.arch && target.backend == backend
        })
    };
    let fallback = find("cpu")
        .or_else(|| {
            if hardware.os == "macos" {
                find("metal")
            } else {
                None
            }
        })
        .context("This OS and architecture have no verified runtime in the current release.")?;
    let primary = match preference {
        "cpu" => None,
        "auto" if hardware.metal => find("metal").map(|t| (t, "metal")),
        "auto" if hardware.cuda => find("cuda").map(|t| (t, "cuda")),
        "auto" if hardware.vulkan => find("vulkan").map(|t| (t, "vulkan")),
        "auto" => None,
        "metal" => Some((
            find("metal").context("Metal is unavailable on this platform.")?,
            "metal",
        )),
        "cuda" => Some((
            find("cuda").context("CUDA is unavailable on this platform.")?,
            "cuda",
        )),
        "vulkan" => Some((
            find("vulkan").context("Vulkan is unavailable on this platform.")?,
            "vulkan",
        )),
        _ => bail!("Invalid acceleration mode."),
    };
    let mut choices = Vec::new();
    if let Some(primary) = primary {
        choices.push(primary);
    }
    choices.push((fallback, "cpu"));
    Ok(choices)
}

pub fn info(root: &Path, hardware: &Hardware, preference: &str) -> RuntimeInfo {
    let choices = select(hardware, preference).unwrap_or_default();
    let installed = manifest()
        .targets
        .iter()
        .filter(|target| {
            target.os == hardware.os
                && target.arch == hardware.arch
                && executable(root, target).is_some()
        })
        .map(|target| target.backend.clone())
        .collect();
    let mut previous = fs::read_dir(root)
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let release = entry.file_name().into_string().ok()?;
            if release == manifest().release || !release.starts_with('b') {
                return None;
            }
            let installed = ["metal", "cpu", "cuda", "vulkan"]
                .iter()
                .any(|backend| entry.path().join(backend).join(".verified").is_file());
            installed.then_some(release)
        })
        .collect::<Vec<_>>();
    previous.sort();
    // Find the newest installed version
    let installed_release = std::fs::read_dir(root)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| name.starts_with('b'))
        .max_by(|a, b| {
            let na = a.trim_start_matches('b').parse::<u32>().unwrap_or(0);
            let nb = b.trim_start_matches('b').parse::<u32>().unwrap_or(0);
            na.cmp(&nb)
        })
        .unwrap_or_else(|| manifest().release.clone());
    RuntimeInfo {
        release: installed_release,
        suggested: choices.first().map(|(_, name)| name.to_string()),
        installed,
        previous,
    }
}

fn directory(root: &Path, target: &Target) -> PathBuf {
    root.join(&manifest().release).join(&target.backend)
}

pub fn executable(root: &Path, target: &Target) -> Option<PathBuf> {
    // Search all version directories for the executable, newest first
    let runtime_root = root;
    let mut versions: Vec<String> = fs::read_dir(runtime_root)
        .ok()?
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| name.starts_with('b'))
        .collect();
    versions.sort_by(|a, b| b.cmp(a)); // Newest first (descending)

    for version in versions {
        let dir = runtime_root.join(version).join(&target.backend);
        let exe = dir.join(if target.os == "windows" {
            "llama-server.exe"
        } else {
            "llama-server"
        });
        if dir.join(".verified").is_file()
            && fs::symlink_metadata(&exe).is_ok_and(|m| m.is_file())
            && profiler(&exe).is_file()
        {
            return Some(exe);
        }
    }
    None
}

pub fn profiler(server: &Path) -> PathBuf {
    server.with_file_name(if cfg!(windows) {
        "llama-fit-params.exe"
    } else {
        "llama-fit-params"
    })
}

pub async fn install(
    client: &Client,
    root: &Path,
    target: &'static Target,
    repair: bool,
    cancel: &CancellationToken,
    report: impl Fn(Progress) + Send,
) -> Result<PathBuf> {
    let destination = directory(root, target);
    let parent = destination.parent().context("Missing runtime directory")?;
    let backup = destination.with_extension("previous");
    if backup.exists() {
        if destination.exists() {
            fs::remove_dir_all(&backup)?;
        } else {
            fs::rename(&backup, &destination)?;
        }
    }
    if !repair {
        if let Some(exe) = executable(root, target) {
            return Ok(exe);
        }
    }
    let cache = destination.with_extension("downloads");
    fs::create_dir_all(&cache)?;
    let files = cache.join("files");
    if files.exists() {
        fs::remove_dir_all(&files)?;
    }
    fs::create_dir(&files)?;
    let total: u64 = target.assets.iter().map(|asset| asset.size).sum();
    transfer::available(parent, total.saturating_mul(3))?;
    let mut previous = 0;
    for asset in &target.assets {
        validate_asset(asset)?;
        let archive = cache.join(&asset.name);
        let url = format!(
            "https://github.com/ggml-org/llama.cpp/releases/download/{}/{}",
            manifest().release,
            asset.name
        );
        transfer::fetch(
            client,
            &url,
            &archive,
            asset.size,
            &asset.sha256,
            cancel,
            |mut p| {
                p.bytes += previous;
                p.total = total;
                p.eta = p
                    .speed
                    .and_then(|speed| (total - p.bytes).checked_div(speed));
                report(p);
            },
        )
        .await?;
        previous += asset.size;
        report(Progress::phase("extracting", previous, total));
        let output = files.clone();
        let token = cancel.clone();
        tokio::task::spawn_blocking(move || extract(&archive, &output, &token)).await??;
    }
    #[cfg(windows)]
    install_windows_crt(&files)?;
    let exe = files.join(if target.os == "windows" {
        "llama-server.exe"
    } else {
        "llama-server"
    });
    ensure!(
        exe.is_file() && profiler(&exe).is_file(),
        "Verified archive did not contain llama-server and its memory profiler."
    );
    ensure!(!cancel.is_cancelled(), "Runtime setup was stopped.");
    fs::write(files.join(".verified"), &manifest().release)?;
    // Keep a previous installation available if publishing its replacement fails.
    if destination.exists() {
        fs::rename(&destination, &backup)?;
    }
    if let Err(error) = fs::rename(&files, &destination) {
        if backup.exists() {
            let _ = fs::rename(&backup, &destination);
        }
        return Err(error).context("Could not publish the verified runtime.");
    }
    let _ = fs::remove_dir_all(&backup);
    let _ = fs::remove_dir_all(&cache);
    executable(root, target).context("Verified runtime could not be opened.")
}

/// Dynamically download and install the latest llama.cpp release from GitHub.
/// Finds the correct asset for the current OS/arch and installs it.
pub async fn install_dynamic(
    client: &Client,
    root: &Path,
    hardware: &Hardware,
    backend: &str,
    cancel: &CancellationToken,
    report: impl Fn(Progress) + Send,
) -> Result<PathBuf> {
    // Fetch the latest release from GitHub
    let (tag, assets) = fetch_latest_release(client).await?;
    let version = tag.trim_start_matches('b').to_string();
    let version_dir = format!("b{}", version);

    // Find the target info from the bundled manifest for this OS/arch/backend
    let target = manifest()
        .targets
        .iter()
        .find(|t| {
            t.os == hardware.os
                && t.arch == hardware.arch
                && t.backend == backend
        })
        .context("No target found for this hardware/backend.")?;

    // Find the matching asset in the GitHub release
    let asset = find_asset_for_target(&assets, &target.os, &target.arch, backend)
        .context(format!("No asset found for {} {} {} in release {}.", target.os, target.arch, backend, tag))?;

    // For Windows CUDA, also find the cudart zip to merge DLLs
    let cudart_asset = if target.os == "windows" && backend == "cuda" {
        find_cudart_asset(&assets, &target.os, &target.arch)
    } else {
        None
    };

    let destination = root.join(&version_dir).join(backend);
    let parent = destination.parent().context("Missing runtime directory")?;
    fs::create_dir_all(&parent)?;

    // Check if already installed
    let exe_name = if target.os == "windows" { "llama-server.exe" } else { "llama-server" };
    let exe_path = destination.join(exe_name);
    if exe_path.is_file() && destination.join(".verified").is_file() {
        return Ok(exe_path);
    }

    // Download the asset
    let cache = parent.join(format!("{}.downloads", version_dir));
    fs::create_dir_all(&cache)?;
    let archive_path = cache.join(&asset.name);
    report(Progress::phase("downloading", 0, asset.size));

    let response = client
        .get(&asset.browser_download_url)
        .send()
        .await?
        .error_for_status()?;
    let file = fs::File::create(&archive_path)?;
    let mut downloaded = 0u64;
    let mut stream = response.bytes_stream();
    use futures_util::StreamExt;
    use tokio::io::AsyncWriteExt;
    let mut tokio_file = tokio::fs::File::from_std(file);
    while let Some(chunk) = stream.next().await {
        ensure!(!cancel.is_cancelled(), "Download stopped.");
        let chunk = chunk?;
        tokio_file.write_all(&chunk).await?;
        downloaded += chunk.len() as u64;
        report(Progress {
            phase: "downloading",
            bytes: downloaded,
            total: asset.size,
            speed: None,
            eta: None,
        });
    }
    drop(tokio_file);

    // Extract
    report(Progress::phase("extracting", asset.size, asset.size));
    let files_dir = cache.join("files");
    if files_dir.exists() {
        fs::remove_dir_all(&files_dir)?;
    }
    fs::create_dir_all(&files_dir)?;

    let file = fs::File::open(&archive_path)?;
    if asset.name.ends_with(".zip") {
        let mut archive = zip::ZipArchive::new(file)?;
        archive.extract(&files_dir)?;
    } else if asset.name.ends_with(".tar.gz") || asset.name.ends_with(".tgz") {
        let tar = flate2::read::GzDecoder::new(file);
        let mut archive = tar::Archive::new(tar);
        archive.unpack(&files_dir)?;
    } else {
        bail!("Unsupported archive format: {}", asset.name);
    }

    // Find the executable in the extracted files
    let mut found_exe = None;
    for entry in walkdir_simple(&files_dir)? {
        if entry.file_name() == Some(std::ffi::OsStr::new(exe_name)) {
            found_exe = Some(entry);
            break;
        }
    }
    let _exe = found_exe.context("llama-server not found in extracted archive.")?;

    // For Windows CUDA, also download and extract the cudart zip to get CUDA runtime DLLs
    if let Some(cudart) = cudart_asset {
        report(Progress::phase("downloading_cudart", 0, cudart.size));
        let cudart_path = cache.join(&cudart.name);
        let response = client
            .get(&cudart.browser_download_url)
            .send()
            .await?
            .error_for_status()?;
        let mut tokio_file = tokio::fs::File::create(&cudart_path).await?;
        let mut stream = response.bytes_stream();
        use tokio::io::AsyncWriteExt;
        let mut cudart_downloaded = 0u64;
        while let Some(chunk) = stream.next().await {
            ensure!(!cancel.is_cancelled(), "Download stopped.");
            let chunk = chunk?;
            tokio_file.write_all(&chunk).await?;
            cudart_downloaded += chunk.len() as u64;
            report(Progress {
                phase: "downloading_cudart",
                bytes: cudart_downloaded,
                total: cudart.size,
                speed: None,
                eta: None,
            });
        }
        drop(tokio_file);

        // Extract cudart zip into the same files directory
        let cudart_files_dir = cache.join("cudart_files");
        if cudart_files_dir.exists() {
            fs::remove_dir_all(&cudart_files_dir)?;
        }
        fs::create_dir_all(&cudart_files_dir)?;
        let cudart_file = fs::File::open(&cudart_path)?;
        let mut cudart_archive = zip::ZipArchive::new(cudart_file)?;
        cudart_archive.extract(&cudart_files_dir)?;

        // Copy all cudart DLLs into the main files directory
        for entry in walkdir_simple(&cudart_files_dir)? {
            if let Some(file_name) = entry.file_name() {
                let dest = files_dir.join(file_name);
                fs::copy(&entry, &dest)?;
            }
        }
        let _ = fs::remove_dir_all(&cudart_files_dir);
        let _ = fs::remove_file(&cudart_path);
    }

    // Move to destination
    if destination.exists() {
        fs::remove_dir_all(&destination)?;
    }
    fs::create_dir_all(&destination)?;
    // Copy all extracted files
    for entry in walkdir_simple(&files_dir)? {
        let relative = entry.strip_prefix(&files_dir)?;
        let dest_path = destination.join(relative);
        if let Some(parent) = dest_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(&entry, &dest_path)?;
    }
    fs::write(destination.join(".verified"), &version_dir)?;

    // Clean up
    let _ = fs::remove_dir_all(&cache);

    Ok(destination.join(exe_name))
}

fn walkdir_simple(dir: &Path) -> Result<Vec<PathBuf>> {
    let mut result = Vec::new();
    if dir.is_dir() {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let path = entry.path();
            if path.is_dir() {
                result.extend(walkdir_simple(&path)?);
            } else {
                result.push(path);
            }
        }
    }
    Ok(result)
}

#[cfg(windows)]
fn install_windows_crt(files: &Path) -> Result<()> {
    let executable = std::env::current_exe()?;
    let resource_dir = executable
        .parent()
        .context("Missing application directory")?
        .join("runtime-crt");
    if cfg!(debug_assertions) && !resource_dir.join("vcruntime140.dll").is_file() {
        return Ok(());
    }
    for name in ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"] {
        fs::copy(resource_dir.join(name), files.join(name)).context(
            "Missing packaged Visual C++ libraries. Reinstall the Parallax App Windows bundle.",
        )?;
    }
    Ok(())
}

fn validate_asset(asset: &Asset) -> Result<()> {
    ensure!(
        asset.size > 0
            && sha_is_valid(&asset.sha256)
            && asset
                .name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
            && (asset.name.ends_with(".zip") || asset.name.ends_with(".tar.gz")),
        "Invalid bundled runtime asset."
    );
    Ok(())
}

fn safe_path(path: &Path) -> Result<PathBuf> {
    let mut clean = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::Normal(piece) => {
                let text = piece
                    .to_str()
                    .context("Runtime archive contains a non-Unicode name.")?;
                ensure!(
                    text.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
                        && !text.ends_with('.'),
                    "Unsafe component in the runtime archive."
                );
                clean.push(piece);
            }
            _ => bail!("Unsafe path in the runtime archive."),
        }
    }
    Ok(clean)
}

fn needed(name: &str) -> bool {
    matches!(
        name,
        "llama-server" | "llama-fit-params" | "llama-fit-params.exe"
    ) || name == "llama-server.exe"
        || name.starts_with("LICENSE")
        || name.ends_with(".dll")
        || (!name.contains("-impl") && (name.ends_with(".dylib") || name.contains(".so")))
        || name.contains("server-impl")
        || name.contains("fit-params-impl")
}

fn write_entry(
    mut input: impl Read,
    path: &Path,
    size: u64,
    cancel: &CancellationToken,
) -> Result<()> {
    ensure!(size <= 2_000_000_000, "Runtime archive entry is too large.");
    let mut file = File::options().write(true).create_new(true).open(path)?;
    let mut buffer = vec![0; 1024 * 1024];
    let mut remaining = size;
    while remaining > 0 {
        ensure!(!cancel.is_cancelled(), "Runtime setup was stopped.");
        let read = remaining.min(buffer.len() as u64) as usize;
        input.read_exact(&mut buffer[..read])?;
        io::Write::write_all(&mut file, &buffer[..read])?;
        remaining -= read as u64;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(
            if path
                .file_name()
                .is_some_and(|n| n == "llama-server" || n == "llama-fit-params")
            {
                0o755
            } else {
                0o644
            },
        ))?;
    }
    Ok(())
}

fn extract(archive: &Path, destination: &Path, cancel: &CancellationToken) -> Result<()> {
    let input = File::open(archive)?;
    if archive.extension().is_some_and(|ext| ext == "zip") {
        let mut zip = zip::ZipArchive::new(input)?;
        for i in 0..zip.len() {
            let entry = zip.by_index(i)?;
            let path = safe_path(Path::new(entry.name()))?;
            ensure!(
                entry.is_dir()
                    || entry
                        .unix_mode()
                        .is_none_or(|mode| matches!(mode & 0o170000, 0 | 0o100000)),
                "Unsupported link in runtime ZIP."
            );
            if !entry.is_dir() {
                let name = path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .context("Missing runtime file name")?;
                if needed(name) && !(name.starts_with("LICENSE") && destination.join(name).exists())
                {
                    let size = entry.size();
                    write_entry(entry, &destination.join(name), size, cancel)?;
                }
            }
        }
        return Ok(());
    }
    let mut tar = tar::Archive::new(GzDecoder::new(input));
    let mut links = Vec::new();
    for entry in tar.entries()? {
        let entry = entry?;
        let path = safe_path(&entry.path()?)?;
        let kind = entry.header().entry_type();
        if kind.is_dir() {
            continue;
        }
        ensure!(
            kind.is_file() || kind.is_symlink(),
            "Unsupported entry in the runtime archive."
        );
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .context("Missing runtime file name")?;
        if kind.is_symlink() {
            let link = safe_path(&entry.link_name()?.context("Missing runtime library link")?)?;
            ensure!(
                link.components().count() == 1,
                "Unsafe runtime library link target."
            );
            if needed(name) {
                links.push((destination.join(name), link));
            }
        } else if needed(name) && !(name.starts_with("LICENSE") && destination.join(name).exists())
        {
            let size = entry.size();
            write_entry(entry, &destination.join(name), size, cancel)?;
        }
    }
    #[cfg(unix)]
    {
        // Some release archives alias optional components that we intentionally omit.
        // Resolve each retained link through the flat list before creating it.
        for (name, link) in &links {
            let mut target = destination.join(link);
            let mut depth = 0;
            while let Some((_, next)) = links.iter().find(|(alias, _)| alias == &target) {
                depth += 1;
                ensure!(
                    depth <= links.len(),
                    "Runtime archive contains a link cycle."
                );
                target = destination.join(next);
            }
            ensure!(
                target.is_file(),
                "Runtime archive is missing a linked library."
            );
            std::os::unix::fs::symlink(link, name)?;
        }
    }
    #[cfg(not(unix))]
    ensure!(
        links.is_empty(),
        "Symbolic links are unsupported for this runtime."
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runtime_releases_and_fallbacks_are_explicit() {
        for target in &manifest().targets {
            for asset in &target.assets {
                validate_asset(asset).unwrap();
            }
        }
        let mut hardware = Hardware {
            os: "linux".into(),
            arch: "x86_64".into(),
            cpu: "test".into(),
            memory: 0,
            available_memory: 0,
            gpu: None,
            vram: None,
            metal: false,
            cuda: true,
            vulkan: true,
        };
        let modes = |hardware: &Hardware, preference| {
            select(hardware, preference)
                .unwrap()
                .into_iter()
                .map(|(_, mode)| mode)
                .collect::<Vec<_>>()
        };
        assert_eq!(modes(&hardware, "auto"), ["cuda", "cpu"]);
        hardware.cuda = false;
        assert_eq!(modes(&hardware, "auto"), ["vulkan", "cpu"]);
        assert_eq!(modes(&hardware, "cpu"), ["cpu"]);
        hardware.os = "macos".into();
        hardware.arch = "aarch64".into();
        hardware.metal = true;
        assert_eq!(modes(&hardware, "auto"), ["metal", "cpu"]);
        hardware.arch = "unsupported".into();
        assert!(select(&hardware, "auto").is_err());
    }

    #[test]
    fn archive_rejects_traversal_and_escaping_links() {
        // On Windows a backslash is a native separator, so "folder\\escape" parses
        // into two confined components and the character check passes by design.
        let paths: &[&str] = if cfg!(windows) {
            &["../../escape", "/tmp/escape", "C:/escape"]
        } else {
            &["../../escape", "/tmp/escape", "C:/escape", "folder\\escape"]
        };
        for path in paths {
            assert!(safe_path(Path::new(path)).is_err(), "{path}");
        }
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("unsafe.tar.gz");
        let encoder = flate2::write::GzEncoder::new(
            File::create(&file).unwrap(),
            flate2::Compression::fast(),
        );
        let mut tar = tar::Builder::new(encoder);
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(tar::EntryType::Symlink);
        header.set_size(0);
        tar.append_link(&mut header, "libfoo.dylib", "../../escape")
            .unwrap();
        tar.into_inner().unwrap().finish().unwrap();
        assert!(extract(&file, tmp.path(), &CancellationToken::new()).is_err());
    }
}
