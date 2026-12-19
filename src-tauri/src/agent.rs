use anyhow::{ensure, Context, Result};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    io::{BufRead, BufReader, Read, Write},
    path::{Component, Path, PathBuf},
    sync::Mutex,
};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

/// Global todo list for Mechanic mode. Tracks multi-step tasks across turns.
static TODO_LIST: Mutex<Vec<serde_json::Value>> = Mutex::new(Vec::new());

const FILE_LIMIT: usize = 16 * 1024;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Project {
    pub name: String,
    pub path: PathBuf,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Deny,
    Once,
    Kind,
    Session,
}

#[derive(Clone, Serialize)]
pub struct Approval {
    id: String,
    project: String,
    action: &'static str,
    path: String,
    content: Option<String>,
    remember: bool,
    command: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    session: bool,
}

#[cfg(test)]
impl Approval {
    pub(crate) fn id(&self) -> &str {
        &self.id
    }
}

#[derive(Clone, Copy, Eq, Hash, PartialEq)]
enum Kind {
    List,
    Read,
    Write,
    Create,
    CreateFolder,
    Move,
    Delete,
    Terminal,
    Search,
    RunCommand,
    ApplyPatch,
    TodoWrite,
    TodoRead,
    FetchUrl,
}

impl Kind {
    fn remember(self) -> bool {
        matches!(self, Self::List | Self::Read | Self::Terminal | Self::Search)
    }

    fn label(self) -> &'static str {
        match self {
            Self::List => "List project folder",
            Self::Read => "Read text file",
            Self::Write => "Create or replace text file",
            Self::Create => "Create text file",
            Self::CreateFolder => "Create project folder",
            Self::Move => "Move or rename file",
            Self::Delete => "Delete file",
            Self::Terminal => "Run workspace command",
            Self::Search => "Search project files",
            Self::RunCommand => "Run shell command",
            Self::ApplyPatch => "Apply patch to file",
            Self::TodoWrite => "Update task list",
            Self::TodoRead => "Read task list",
            Self::FetchUrl => "Fetch web page",
        }
    }
}

struct Operation {
    kind: Kind,
    path: PathBuf,
    content: Option<String>,
    command: Option<String>,
    destination: Option<PathBuf>,
    lines: Option<(u64, u64)>,
    query: Option<String>,
    todos: Option<Vec<serde_json::Value>>,
    url: Option<String>,
}

fn project_path(path: &str, allow_root: bool) -> Result<PathBuf> {
    ensure!(
        !path.is_empty()
            && path.len() <= 1024
            && !path.contains([':', '\\'])
            && !path.chars().any(char::is_control),
        "Use a relative project path."
    );
    ensure!(
        (allow_root && path == ".")
            || Path::new(path).components().all(
                |part| matches!(part, Component::Normal(s) if !s.to_string_lossy().starts_with('.'))
            ),
        "Use a visible path inside the project."
    );
    Ok(path.into())
}

impl Operation {
    fn parse(name: &str, arguments: &str) -> Result<Self> {
        let kind = match name {
            "list_files" => Kind::List,
            "read_file" | "read_lines" => Kind::Read,
            "write_file" => Kind::Write,
            "create_file" => Kind::Create,
            "create_folder" => Kind::CreateFolder,
            "move_file" => Kind::Move,
            "delete_file" => Kind::Delete,
            "workspace_command" => Kind::Terminal,
            "search_files" => Kind::Search,
            "run_command" => Kind::RunCommand,
            "apply_patch" => Kind::ApplyPatch,
            "todo_write" => Kind::TodoWrite,
            "todo_read" => Kind::TodoRead,
            "fetch_url" => Kind::FetchUrl,
            _ => anyhow::bail!("Unknown workspace action."),
        };
        let args: Value = serde_json::from_str(arguments)?;
        let command = if matches!(kind, Kind::Terminal | Kind::RunCommand) {
            let command = args["command"]
                .as_str()
                .context("Choose a workspace command.")?;
            if kind == Kind::Terminal {
                ensure!(
                    matches!(command, "pwd" | "ls" | "cat" | "wc"),
                    "Available workspace commands are pwd, ls, cat, and wc."
                );
            } else {
                ensure!(
                    !command.is_empty() && command.len() <= 4096,
                    "Command must be between 1 and 4096 characters."
                );
            }
            Some(command.to_owned())
        } else {
            None
        };
        let path = if matches!(kind, Kind::RunCommand | Kind::TodoWrite | Kind::TodoRead | Kind::FetchUrl) {
            PathBuf::from(".")
        } else {
            project_path(
                args["path"]
                    .as_str()
                    .context("A relative path is required.")?,
                kind == Kind::List || matches!(command.as_deref(), Some("pwd" | "ls")),
            )?
        };
        let destination = if kind == Kind::Move {
            Some(project_path(
                args["destination"]
                    .as_str()
                    .context("A destination path is required.")?,
                false,
            )?)
        } else {
            None
        };
        let content = if matches!(kind, Kind::Write | Kind::Create | Kind::ApplyPatch) {
            let text = args["content"]
                .as_str()
                .context("Text content is required.")?;
            ensure!(
                text.len() <= FILE_LIMIT,
                "File content exceeds the workspace tool limit."
            );
            Some(text.into())
        } else {
            None
        };
        let lines = if name == "read_lines" {
            let first = args["start"]
                .as_u64()
                .context("Enter a positive start line.")?;
            let last = args["end"].as_u64().context("Enter a positive end line.")?;
            ensure!(
                first > 0 && first <= last && last - first < 200,
                "Select up to 200 lines, starting at line 1 or later."
            );
            Some((first, last))
        } else {
            None
        };
        let query = if kind == Kind::Search {
            let text = args["query"]
                .as_str()
                .context("A search query is required.")?;
            ensure!(
                !text.is_empty() && text.len() <= 256,
                "Search query must be between 1 and 256 characters."
            );
            Some(text.to_owned())
        } else {
            None
        };
        let todos = if kind == Kind::TodoWrite {
            let list = args["todos"]
                .as_array()
                .context("Todos must be an array.")?;
            ensure!(list.len() <= 50, "At most 50 todo items.");
            Some(list.clone())
        } else {
            None
        };
        let url = if kind == Kind::FetchUrl {
            let text = args["url"]
                .as_str()
                .context("A URL is required.")?;
            ensure!(
                text.starts_with("https://") && text.len() <= 2048,
                "URL must start with https:// and be under 2048 characters."
            );
            Some(text.to_owned())
        } else {
            None
        };
        let path_field = usize::from(!matches!(kind, Kind::RunCommand | Kind::TodoWrite | Kind::TodoRead | Kind::FetchUrl));
        let extra_field = usize::from(todos.is_some() || url.is_some());
        let fields = path_field
            + extra_field
            + usize::from(content.is_some() || command.is_some() || destination.is_some() || query.is_some())
            + 2 * usize::from(lines.is_some());
        ensure!(
            args.as_object().is_some_and(|args| args.len() == fields),
            "Unexpected tool arguments."
        );
        Ok(Self {
            kind,
            path,
            content,
            command,
            destination,
            lines,
            query,
            todos,
            url,
        })
    }

    fn execute(mut self, dir: Dir, root: &Path) -> Result<String> {
        match self.kind {
            Kind::RunCommand => {
                let command_str = self.command.take().context("Missing command.")?;
                return Self::run_shell_command(&command_str, root);
            }
            Kind::TodoWrite => {
                let todos = self.todos.take().context("Missing todos.")?;
                let mut list = TODO_LIST.lock().unwrap();
                *list = todos;
                return Ok(format!("Updated task list with {} items.", list.len()));
            }
            Kind::TodoRead => {
                let list = TODO_LIST.lock().unwrap();
                return Ok(serde_json::to_string(&*list).unwrap_or_else(|_| "[]".into()));
            }
            Kind::FetchUrl => {
                let url = self.url.take().context("Missing URL.")?;
                return Self::fetch_url(&url);
            }
            _ => {}
        }
        if let Some(command) = self.command.take() {
            match command.as_str() {
                "pwd" => {
                    ensure!(self.path == Path::new("."), "Use . with pwd.");
                    return Ok(root.display().to_string());
                }
                "ls" => self.kind = Kind::List,
                "cat" | "wc" => self.kind = Kind::Read,
                _ => unreachable!(),
            }
            let result = self.execute(dir, root)?;
            return Ok(if command == "wc" {
                format!(
                    "{} lines, {} words, {} bytes",
                    result.lines().count(),
                    result.split_whitespace().count(),
                    result.len()
                )
            } else {
                result
            });
        }
        let path = &self.path;
        let resolved = match dir.canonicalize(path) {
            Ok(resolved) => resolved,
            Err(error)
                if error.kind() == std::io::ErrorKind::NotFound
                    && matches!(self.kind, Kind::Write | Kind::Create | Kind::CreateFolder) =>
            {
                dir.canonicalize(
                    path.parent()
                        .filter(|p| !p.as_os_str().is_empty())
                        .unwrap_or(Path::new(".")),
                )?
                .join(path.file_name().context("Missing file name.")?)
            }
            Err(error) => return Err(error.into()),
        };
        ensure!(
            resolved
                .components()
                .filter(|part| *part != Component::CurDir)
                .eq(path.components().filter(|part| *part != Component::CurDir)),
            "Symbolic links are unavailable to workspace tools."
        );
        match self.kind {
            Kind::List => {
                let mut names = Vec::new();
                let mut truncated = false;
                for entry in dir.read_dir(path)?.take(257) {
                    let entry = entry?;
                    let name = entry.file_name().to_string_lossy().into_owned();
                    if names.len() == 128 {
                        truncated = true;
                        break;
                    }
                    if !name.starts_with('.')
                        && !name.chars().any(char::is_control)
                        && !entry.file_type()?.is_symlink()
                    {
                        names.push(if entry.file_type()?.is_dir() {
                            format!("{name}/")
                        } else {
                            name
                        });
                    }
                }
                names.sort_unstable();
                Ok(json!({"entries":names,"truncated":truncated}).to_string())
            }
            Kind::Read => {
                ensure!(
                    dir.symlink_metadata(path)?.is_file(),
                    "Select a regular text file."
                );
                let file = dir.open(path)?;
                if let Some((first, last)) = self.lines {
                    return read_lines(file, first, last);
                }
                let mut bytes = Vec::new();
                file.take((FILE_LIMIT + 1) as u64).read_to_end(&mut bytes)?;
                ensure!(
                    bytes.len() <= FILE_LIMIT,
                    "File exceeds the workspace tool limit."
                );
                Ok(String::from_utf8(bytes).context("Select a UTF-8 text file.")?)
            }
            Kind::CreateFolder => {
                dir.create_dir(path)?;
                Ok(format!("Created folder {}", path.display()))
            }
            Kind::Write | Kind::Create => {
                if let Ok(metadata) = dir.symlink_metadata(path) {
                    ensure!(metadata.is_file(), "Select a regular text file.");
                }
                let temporary = path.with_file_name(format!(".parallax-{}", uuid::Uuid::new_v4()));
                let mut options = OpenOptions::new();
                options.write(true).create_new(true);
                let mut file = dir.open_with(&temporary, &options)?;
                let result = file
                    .write_all(self.content.as_deref().unwrap_or_default().as_bytes())
                    .and_then(|()| file.sync_all());
                drop(file);
                let publish = result.and_then(|()| {
                    if self.kind == Kind::Create {
                        dir.hard_link(&temporary, &dir, path)
                    } else {
                        dir.rename(&temporary, &dir, path)
                    }
                });
                let _ = dir.remove_file(&temporary);
                publish?;
                Ok(format!("Saved {}", path.display()))
            }
            Kind::Move => {
                let destination = self.destination.context("Missing move destination.")?;
                ensure!(
                    dir.symlink_metadata(path)?.is_file(),
                    "Only regular files can be moved."
                );
                let parent = destination
                    .parent()
                    .filter(|path| !path.as_os_str().is_empty())
                    .unwrap_or(Path::new("."));
                ensure!(
                    dir.canonicalize(parent)?
                        .components()
                        .filter(|part| *part != Component::CurDir)
                        .eq(parent
                            .components()
                            .filter(|part| *part != Component::CurDir)),
                    "Symbolic links are unavailable to workspace tools."
                );
                dir.hard_link(path, &dir, &destination)?;
                if let Err(error) = dir.remove_file(path) {
                    let _ = dir.remove_file(&destination);
                    return Err(error.into());
                }
                Ok(format!(
                    "Moved {} to {}",
                    path.display(),
                    destination.display()
                ))
            }
            Kind::Search => {
                let query = self.query.context("Missing search query.")?;
                let regex = regex::Regex::new(&query)
                    .context("Invalid regex pattern. Check your search query.")?;
                let mut matches = Vec::new();
                Self::search_recursive(&dir, path, &regex, &mut matches, 0)?;
                if matches.is_empty() {
                    Ok(format!("No matches for \"{query}\" in {}", path.display()))
                } else {
                    let truncated = matches.len() > 50;
                    matches.truncate(50);
                    Ok(json!({"matches":matches,"truncated":truncated,"query":query}).to_string())
                }
            }
            Kind::ApplyPatch => {
                let patch = self.content.context("Missing patch content.")?;
                Self::apply_unified_patch(&dir, path, &patch)?;
                Ok(format!("Applied patch to {}", path.display()))
            }
            Kind::Terminal | Kind::RunCommand | Kind::TodoWrite | Kind::TodoRead | Kind::FetchUrl => unreachable!(),
            Kind::Delete => {
                ensure!(
                    dir.symlink_metadata(path)?.is_file(),
                    "Only regular files can be deleted."
                );
                dir.remove_file(path)?;
                Ok(format!("Deleted {}", path.display()))
            }
        }
    }

    fn apply_unified_patch(dir: &Dir, path: &Path, patch: &str) -> Result<()> {
        // Simple unified diff patch applier.
        // Expects lines starting with ' ', '-', '+' and '@@' hunk headers.
        let mut file = dir.open(path)?;
        let mut original = String::new();
        file.read_to_string(&mut original)?;
        let original_lines: Vec<&str> = original.lines().collect();

        let mut result: Vec<String> = Vec::new();
        let mut src_line = 0usize; // current line in original
        let patch_lines: Vec<&str> = patch.lines().collect();
        let mut i = 0;

        while i < patch_lines.len() {
            let line = patch_lines[i];
            if line.starts_with("@@") {
                // Parse hunk header: @@ -start,count +start,count @@
                // For simplicity, we just skip to the next hunk and apply changes sequentially.
                i += 1;
                continue;
            }
            if line.starts_with(' ') {
                // Context line: must match original
                let ctx = &line[1..];
                if src_line < original_lines.len() && original_lines[src_line] == ctx {
                    result.push(ctx.to_string());
                    src_line += 1;
                } else {
                    anyhow::bail!("Patch context mismatch at line {}", src_line + 1);
                }
                i += 1;
            } else if line.starts_with('-') {
                // Removed line: must match original, skip it
                let removed = &line[1..];
                if src_line < original_lines.len() && original_lines[src_line] == removed {
                    src_line += 1;
                } else {
                    anyhow::bail!("Patch removal mismatch at line {}", src_line + 1);
                }
                i += 1;
            } else if line.starts_with('+') {
                // Added line
                result.push(line[1..].to_string());
                i += 1;
            } else if line.is_empty() {
                i += 1;
            } else {
                // Unknown line, skip
                i += 1;
            }
        }

        // Add remaining original lines
        while src_line < original_lines.len() {
            result.push(original_lines[src_line].to_string());
            src_line += 1;
        }

        let new_content = result.join("\n") + "\n";
        let temporary = path.with_file_name(format!(".parallax-{}", uuid::Uuid::new_v4()));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        let mut file = dir.open_with(&temporary, &options)?;
        file.write_all(new_content.as_bytes())?;
        file.sync_all()?;
        drop(file);
        dir.rename(&temporary, &dir, path)?;
        let _ = dir.remove_file(&temporary);
        Ok(())
    }

    fn fetch_url(url: &str) -> Result<String> {
        let client = reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .user_agent("Parallax-Mechanic/1.0")
            .build()
            .context("Failed to create HTTP client.")?;
        let response = client
            .get(url)
            .send()
            .context("Failed to fetch URL.")?;
        let status = response.status();
        let text = response
            .text()
            .context("Failed to read response body.")?;
        // Truncate to 50KB to avoid overwhelming the context.
        let truncated = if text.len() > 50_000 {
            format!("{}...\n[truncated at 50KB]", &text[..50_000])
        } else {
            text
        };
        Ok(format!("Status: {}\n\n{}", status, truncated))
    }

    fn run_shell_command(command_str: &str, root: &Path) -> Result<String> {
        use std::process::Command;
        #[cfg(windows)]
        let output = Command::new("cmd")
            .args(["/C", command_str])
            .current_dir(root)
            .output();
        #[cfg(not(windows))]
        let output = Command::new("sh")
            .args(["-c", command_str])
            .current_dir(root)
            .output();
        let output = output.context("Failed to run command.")?;
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let status = output.status;
        let mut result = String::new();
        if !stdout.is_empty() {
            result.push_str("stdout:\n");
            result.push_str(&stdout);
        }
        if !stderr.is_empty() {
            result.push_str("\nstderr:\n");
            result.push_str(&stderr);
        }
        if result.is_empty() {
            result.push_str("(no output)");
        }
        result.push_str(&format!("\n(exit code: {})", status.code().unwrap_or(-1)));
        Ok(result)
    }

    fn search_recursive(
        dir: &Dir,
        path: &Path,
        regex: &regex::Regex,
        matches: &mut Vec<Value>,
        depth: usize,
    ) -> Result<()> {
        if depth > 8 || matches.len() >= 200 {
            return Ok(());
        }
        let metadata = dir.symlink_metadata(path)?;
        if metadata.is_dir() {
            for entry in dir.read_dir(path)? {
                let entry = entry?;
                let name = entry.file_name();
                if name.to_string_lossy().starts_with('.') {
                    continue;
                }
                Self::search_recursive(dir, &path.join(name), regex, matches, depth + 1)?;
            }
        } else if metadata.is_file() {
            let file = dir.open(path)?;
            let mut reader = BufReader::new(file).take(1024 * 1024);
            let mut line = String::new();
            let mut number = 0u32;
            loop {
                line.clear();
                let bytes = reader.read_line(&mut line)?;
                if bytes == 0 {
                    break;
                }
                number += 1;
                if let Some(m) = regex.find(line.trim_end()) {
                    let start = m.start().saturating_sub(40);
                    let end = (m.end() + 40).min(line.trim_end().len());
                    matches.push(json!({
                        "path": path.display().to_string(),
                        "line": number,
                        "text": line.trim_end()[start..end],
                    }));
                    if matches.len() >= 200 {
                        break;
                    }
                }
            }
        }
        Ok(())
    }
}

fn read_lines(file: impl Read, first: u64, last: u64) -> Result<String> {
    let mut reader = BufReader::new(file).take(4 * 1024 * 1024);
    let mut line = Vec::new();
    let mut output = String::new();
    for number in 1..=last {
        line.clear();
        let bytes = reader.read_until(b'\n', &mut line)?;
        ensure!(
            reader.limit() != 0,
            "The requested lines exceed the file scan limit."
        );
        if bytes == 0 {
            ensure!(
                !output.is_empty(),
                "The starting line is beyond the end of the file."
            );
            break;
        }
        if number >= first {
            let text = std::str::from_utf8(&line).context("Select a UTF-8 text file.")?;
            let prefix = format!("{number}: ");
            ensure!(
                output.len() + prefix.len() + text.len() <= FILE_LIMIT,
                "Select a smaller line range."
            );
            output.push_str(&prefix);
            output.push_str(text);
        }
    }
    Ok(output)
}

pub fn open_project(project: &Project) -> Result<(PathBuf, Dir)> {
    ensure!(
        project.path.is_absolute()
            && (1..=100).contains(&project.name.trim().chars().count())
            && !project.name.chars().any(char::is_control),
        "Select a project folder and enter a name."
    );
    let root = project.path.canonicalize()?;
    ensure!(root.parent().is_some(), "Choose a project folder.");
    let dir = Dir::open_ambient_dir(&root, ambient_authority())?;
    Ok((root, dir))
}

pub fn tools() -> Value {
    json!([
        {"type":"function","function":{"name":"workspace_command","description":"Run a built-in workspace command. Use . with pwd, a folder with ls, or a UTF-8 file with cat and wc.","parameters":{"type":"object","properties":{"command":{"type":"string","enum":["pwd","ls","cat","wc"]},"path":{"type":"string"}},"required":["command","path"],"additionalProperties":false}}},
        tool(
            "list_files",
            "List a folder inside this project. Use . for the project root.",
            false
        ),
        tool(
            "read_file",
            "Read one UTF-8 text file in this project.",
            false
        ),
        tool(
            "write_file",
            "Create or replace one project text file. Supply its complete new contents.",
            true
        ),
        {"type":"function","function":{"name":"read_lines","description":"Read up to 200 numbered lines of a UTF-8 project file. Use an inclusive 1-based line range. Useful when a file is too large to read in full.","parameters":{"type":"object","properties":{"path":{"type":"string"},"start":{"type":"integer","minimum":1},"end":{"type":"integer","minimum":1}},"required":["path","start","end"],"additionalProperties":false}}},
        tool("create_folder", "Create one new folder in the project. Its parent folder must already exist.", false),
        tool("create_file", "Create a new project text file without replacing an existing file.", true),
        {"type":"function","function":{"name":"move_file","description":"Move or rename a regular project file to a new path. The destination must not exist.","parameters":{"type":"object","properties":{"path":{"type":"string"},"destination":{"type":"string"}},"required":["path","destination"],"additionalProperties":false}}},
        {"type":"function","function":{"name":"search_files","description":"Search for a regex pattern across project files. Returns matching file paths, line numbers, and surrounding context. Use . to search the entire project. Supports full regex syntax (e.g., 'fn\\s+\\w+', 'TODO|FIXME', 'import .* from').","parameters":{"type":"object","properties":{"path":{"type":"string","description":"Folder to search, relative to project root. Use . for entire project."},"query":{"type":"string","description":"Regex pattern to search for."}},"required":["path","query"],"additionalProperties":false}}},
        {"type":"function","function":{"name":"run_command","description":"Run an arbitrary shell command in the project directory. Use for builds, tests, git operations, and more. Always asks for approval.","parameters":{"type":"object","properties":{"command":{"type":"string","description":"The shell command to run."}},"required":["command"],"additionalProperties":false}}},
        {"type":"function","function":{"name":"apply_patch","description":"Apply a unified diff patch to a project file. Provide the complete patch text including @@ hunk headers, context lines (space), removals (-), and additions (+).","parameters":{"type":"object","properties":{"path":{"type":"string","description":"Path to the file to patch."},"content":{"type":"string","description":"Unified diff patch text."}},"required":["path","content"],"additionalProperties":false}}},
        {"type":"function","function":{"name":"todo_write","description":"Write or update the task list. Provide the complete list of todos with their status (pending, in_progress, completed). Use this to track multi-step tasks.","parameters":{"type":"object","properties":{"todos":{"type":"array","description":"Array of todo items.","items":{"type":"object","properties":{"content":{"type":"string"},"status":{"type":"string","enum":["pending","in_progress","completed"]}},"required":["content","status"]}}},"required":["todos"],"additionalProperties":false}}},
        {"type":"function","function":{"name":"todo_read","description":"Read the current task list. Returns all todos with their status.","parameters":{"type":"object","properties":{},"additionalProperties":false}}},
        {"type":"function","function":{"name":"fetch_url","description":"Fetch the content of a web page. Use to read documentation, API references, or web resources. Returns the page text (truncated to 50KB).","parameters":{"type":"object","properties":{"url":{"type":"string","description":"The https:// URL to fetch."}},"required":["url"],"additionalProperties":false}}},
        tool(
            "delete_file",
            "Permanently delete one project file. Only use when the user asks to delete it.",
            false
        ),
    ])
}

fn tool(name: &str, description: &str, write: bool) -> Value {
    let mut properties =
        json!({"path":{"type":"string","description":"Path relative to the project folder"}});
    let mut required = vec!["path"];
    if write {
        properties["content"] = json!({"type":"string"});
        required.push("content");
    }
    json!({"type":"function","function":{"name":name,"description":description,"parameters":{"type":"object","properties":properties,"required":required,"additionalProperties":false}}})
}

#[derive(Default)]
pub struct Access {
    pending: Mutex<HashMap<String, oneshot::Sender<Decision>>>,
    squadron_session: std::sync::atomic::AtomicBool,
    remembered: Mutex<HashSet<(String, PathBuf, Kind, Option<String>)>>,
}

impl Access {
    pub fn decide(&self, id: &str, decision: Decision) -> Result<()> {
        let sender = self
            .pending
            .lock()
            .unwrap()
            .remove(id)
            .context("This approval request has expired.")?;
        sender
            .send(decision)
            .map_err(|_| anyhow::anyhow!("This approval request has expired."))
    }

    pub fn reset(&self) {
        self.remembered.lock().unwrap().clear();
        self.squadron_session
            .store(false, std::sync::atomic::Ordering::Relaxed);
    }

    async fn request(
        &self,
        mut approval: Approval,
        cancel: &CancellationToken,
        emit: &impl Fn(crate::inference::ChatEvent) -> Result<()>,
    ) -> Decision {
        let id = uuid::Uuid::new_v4().to_string();
        approval.id = id.clone();
        let (sender, receiver) = oneshot::channel();
        self.pending.lock().unwrap().insert(id.clone(), sender);
        let decision = if emit(crate::inference::ChatEvent::AgentApproval { request: approval })
            .is_ok()
        {
            tokio::select! {
                biased;
                _ = cancel.cancelled() => Decision::Deny,
                response = tokio::time::timeout(std::time::Duration::from_secs(300), receiver) => {
                    response.ok().and_then(Result::ok).unwrap_or(Decision::Deny)
                }
            }
        } else {
            Decision::Deny
        };
        self.pending.lock().unwrap().remove(&id);
        decision
    }

    #[allow(dead_code)]
    pub async fn approve_squadron(
        &self,
        tasks: &[String],
        slots: u32,
        cancel: &CancellationToken,
        emit: &impl Fn(crate::inference::ChatEvent) -> Result<()>,
    ) -> Result<()> {
        use std::sync::atomic::Ordering::Relaxed;
        if self.squadron_session.load(Relaxed) {
            return Ok(());
        }
        let decision = self
            .request(
                Approval {
                    id: String::new(),
                    action: "Run Parallax Squadron",
                    project: "Parallax Squadron".into(),
                    path: format!("{} assignments · up to {slots} in parallel", tasks.len()),
                    command: None,
                    content: Some(tasks.join("\n\n")),
                    remember: false,
                    session: true,
                },
                cancel,
                emit,
            )
            .await;
        ensure!(!cancel.is_cancelled(), "Squadron was cancelled.");
        match decision {
            Decision::Once => Ok(()),
            Decision::Session => {
                self.squadron_session.store(true, Relaxed);
                Ok(())
            }
            _ => anyhow::bail!("The user denied Squadron delegation."),
        }
    }

    pub async fn approve_external(
        &self,
        action: &'static str,
        scope: String,
        path: String,
        command: Option<String>,
        detail: Option<String>,
        cancel: &CancellationToken,
        emit: &impl Fn(crate::inference::ChatEvent) -> Result<()>,
    ) -> Result<()> {
        let request = Approval {
            id: String::new(),
            project: scope,
            action,
            path,
            command,
            content: detail,
            remember: false,
            session: false,
        };
        ensure!(
            matches!(self.request(request, cancel, emit).await, Decision::Once)
                && !cancel.is_cancelled(),
            "The user denied this action."
        );
        Ok(())
    }

    pub async fn run(
        &self,
        chat: &str,
        project: &Project,
        root: &Path,
        dir: &Dir,
        cancel: &CancellationToken,
        call: &crate::inference::ToolCall,
        policy: &crate::settings::Settings,
        emit: &impl Fn(crate::inference::ChatEvent) -> Result<()>,
    ) -> Result<String> {
        let operation = Operation::parse(&call.name, &call.arguments)?;
        let key = (
            chat.to_owned(),
            root.to_owned(),
            operation.kind,
            operation.command.clone(),
        );
        let allowed = self.remembered.lock().unwrap().contains(&key);
        if !(allowed
            || policy.agent_auto_read && matches!(operation.kind, Kind::List | Kind::Read)
            || policy.agent_auto_create && operation.kind == Kind::Create)
        {
            let mut path = root.join(&operation.path).display().to_string();
            if let Some(destination) = &operation.destination {
                path.push_str(&format!(" → {}", root.join(destination).display()));
            }
            if let Some((first, last)) = operation.lines {
                path.push_str(&format!(" (lines {first}–{last})"));
            }
            let approval = Approval {
                id: String::new(),
                project: project.name.clone(),
                action: operation.kind.label(),
                path,
                content: operation.content.clone(),
                remember: operation.kind.remember(),
                session: false,
                command: operation.command.clone(),
            };
            match self.request(approval, cancel, emit).await {
                Decision::Once => {}
                Decision::Kind if operation.kind.remember() => {
                    self.remembered.lock().unwrap().insert(key);
                }
                _ => anyhow::bail!("The user denied this workspace action."),
            }
        }
        ensure!(!cancel.is_cancelled(), "Workspace action cancelled.");
        let dir = dir.try_clone()?;
        let root = root.to_owned();
        let cancel = cancel.clone();
        tokio::task::spawn_blocking(move || {
            ensure!(!cancel.is_cancelled(), "Workspace action cancelled.");
            operation.execute(dir, &root)
        })
        .await?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::inference::{ChatEvent, ToolCall};

    #[test]
    fn creates_folders_and_reads_numbered_lines_without_replacing_files() {
        let temp = tempfile::tempdir().unwrap();
        let (root, dir) = open_project(&Project {
            name: "Fixture".into(),
            path: temp.path().into(),
        })
        .unwrap();
        let create = r#"{"path":"docs"}"#;
        Operation::parse("create_folder", create)
            .unwrap()
            .execute(dir.try_clone().unwrap(), &root)
            .unwrap();
        assert!(Operation::parse("create_folder", create)
            .unwrap()
            .execute(dir.try_clone().unwrap(), &root)
            .is_err());
        dir.write("docs/notes.txt", b"First\nSecond\nThird")
            .unwrap();
        let read = r#"{"path":"docs/notes.txt","start":2,"end":3}"#;
        let result = Operation::parse("read_lines", read)
            .unwrap()
            .execute(dir, &root)
            .unwrap();
        assert_eq!(result, "2: Second\n3: Third");
        assert!(Operation::parse(
            "read_lines",
            r#"{"path":"docs/notes.txt","start":3,"end":2}"#
        )
        .is_err());
        assert!(Operation::parse("create_folder", r#"{"path":"../outside"}"#).is_err());
    }

    #[tokio::test]
    async fn squadron_session_permission_can_be_cleared() {
        let access = Access::default();
        let cancel = CancellationToken::new();
        let tasks = ["Draft".into(), "Review".into()];
        let allow = |decision| {
            let access = &access;
            move |event| {
                let ChatEvent::AgentApproval { request } = event else {
                    panic!("Missing approval.");
                };
                assert!(request.session);
                access.decide(&request.id, decision)
            }
        };
        access
            .approve_squadron(&tasks, 2, &cancel, &allow(Decision::Once))
            .await
            .unwrap();
        access
            .approve_squadron(&tasks, 2, &cancel, &allow(Decision::Session))
            .await
            .unwrap();
        access
            .approve_squadron(&tasks, 2, &cancel, &|_| {
                panic!("Session approval should be remembered.")
            })
            .await
            .unwrap();
        access.reset();
        assert!(access
            .approve_squadron(&tasks, 2, &cancel, &allow(Decision::Deny))
            .await
            .is_err());
    }

    #[tokio::test]
    async fn create_can_be_auto_approved_but_move_asks_and_never_overwrites() {
        let temp = tempfile::tempdir().unwrap();
        let project = Project {
            name: "Test".into(),
            path: temp.path().to_owned(),
        };
        let (root, dir) = open_project(&project).unwrap();
        let access = Access::default();
        let cancel = CancellationToken::new();
        let policy = crate::settings::Settings {
            agent_auto_create: true,
            ..Default::default()
        };
        let create = ToolCall {
            id: "test".into(),
            name: "create_file".into(),
            arguments: json!({"path":"new.txt","content":"original"}).to_string(),
        };
        let no_prompt = |_| panic!("Non-overwriting creation is auto-approved.");
        access
            .run(
                "test", &project, &root, &dir, &cancel, &create, &policy, &no_prompt,
            )
            .await
            .unwrap();
        assert!(access
            .run("test", &project, &root, &dir, &cancel, &create, &policy, &no_prompt)
            .await
            .is_err());
        dir.write("occupied.txt", "keep").unwrap();
        let move_to = |destination| ToolCall {
            id: "test".into(),
            name: "move_file".into(),
            arguments: json!({"path":"new.txt","destination":destination}).to_string(),
        };
        let approve = |event| {
            let ChatEvent::AgentApproval { request } = event else {
                panic!("Missing approval.");
            };
            assert!(!request.remember);
            assert!(request.path.contains(" → "));
            access.decide(&request.id, Decision::Once)
        };
        assert!(access
            .run(
                "test",
                &project,
                &root,
                &dir,
                &cancel,
                &move_to("occupied.txt"),
                &policy,
                &approve
            )
            .await
            .is_err());
        assert_eq!(dir.read_to_string("occupied.txt").unwrap(), "keep");
        access
            .run(
                "test",
                &project,
                &root,
                &dir,
                &cancel,
                &move_to("moved.txt"),
                &policy,
                &approve,
            )
            .await
            .unwrap();
        assert!(!dir.exists("new.txt"));
        assert_eq!(dir.read_to_string("moved.txt").unwrap(), "original");
    }

    #[tokio::test]
    async fn approvals_are_scoped_and_mutations_require_allow_once() {
        let temp = tempfile::tempdir().unwrap();
        let project = Project {
            name: "Test".into(),
            path: temp.path().to_owned(),
        };
        let (root, dir) = open_project(&project).unwrap();
        let cancel = CancellationToken::new();
        let access = Access::default();
        let policy = crate::settings::Settings::default();
        let call = |name: &str, arguments: Value| ToolCall {
            id: "test".into(),
            name: name.into(),
            arguments: arguments.to_string(),
        };
        let write = call(
            "write_file",
            json!({"path":"notes.txt","content":"hello project\n"}),
        );
        let access_ref = &access;
        let accept = |decision| {
            move |event| {
                let ChatEvent::AgentApproval { request } = event else {
                    panic!("Unexpected event")
                };
                access_ref.decide(&request.id, decision)
            }
        };
        assert!(access
            .run(
                "chat",
                &project,
                &root,
                &dir,
                &cancel,
                &write,
                &policy,
                &accept(Decision::Kind)
            )
            .await
            .is_err());
        assert!(!dir.exists("notes.txt"));
        access
            .run(
                "chat",
                &project,
                &root,
                &dir,
                &cancel,
                &write,
                &policy,
                &accept(Decision::Once),
            )
            .await
            .unwrap();

        let read = call("read_file", json!({"path":"notes.txt"}));
        assert_eq!(
            access
                .run(
                    "chat",
                    &project,
                    &root,
                    &dir,
                    &cancel,
                    &read,
                    &policy,
                    &accept(Decision::Kind)
                )
                .await
                .unwrap(),
            "hello project\n"
        );
        let no_request = |_| panic!("Remembered approval should be reused");
        access
            .run(
                "chat",
                &project,
                &root,
                &dir,
                &cancel,
                &read,
                &policy,
                &no_request,
            )
            .await
            .unwrap();
        assert!(access
            .run(
                "other-chat",
                &project,
                &root,
                &dir,
                &cancel,
                &read,
                &policy,
                &accept(Decision::Deny)
            )
            .await
            .is_err());
        access.reset();
        assert!(access
            .run(
                "chat",
                &project,
                &root,
                &dir,
                &cancel,
                &read,
                &policy,
                &accept(Decision::Deny)
            )
            .await
            .is_err());

        let command = call(
            "workspace_command",
            json!({"command":"wc","path":"notes.txt"}),
        );
        assert_eq!(
            access
                .run(
                    "chat",
                    &project,
                    &root,
                    &dir,
                    &cancel,
                    &command,
                    &policy,
                    &accept(Decision::Once)
                )
                .await
                .unwrap(),
            "1 lines, 2 words, 14 bytes"
        );
        assert!(Operation::parse("workspace_command", r#"{"command":"sh","path":"."}"#).is_err());
        assert!(Operation::parse("read_file", r#"{"path":"../outside"}"#).is_err());
        let list = call("list_files", json!({"path":"."}));
        assert!(access
            .run(
                "chat",
                &project,
                &root,
                &dir,
                &cancel,
                &list,
                &policy,
                &accept(Decision::Once)
            )
            .await
            .unwrap()
            .contains("notes.txt"));

        let delete = call("delete_file", json!({"path":"notes.txt"}));
        assert!(access
            .run(
                "chat",
                &project,
                &root,
                &dir,
                &cancel,
                &delete,
                &policy,
                &accept(Decision::Kind)
            )
            .await
            .is_err());
        assert!(dir.exists("notes.txt"));
        access
            .run(
                "chat",
                &project,
                &root,
                &dir,
                &cancel,
                &delete,
                &policy,
                &accept(Decision::Once),
            )
            .await
            .unwrap();
        assert!(!dir.exists("notes.txt"));
    }

    #[cfg(unix)]
    #[test]
    fn rejects_links_outside_the_project() {
        let project = tempfile::tempdir().unwrap();
        let external = tempfile::tempdir().unwrap();
        std::fs::write(external.path().join("outside.txt"), "outside").unwrap();
        std::os::unix::fs::symlink(external.path(), project.path().join("external")).unwrap();
        let (root, dir) = open_project(&Project {
            name: "Test".into(),
            path: project.path().to_owned(),
        })
        .unwrap();
        let operation = Operation::parse(
            "write_file",
            r#"{"path":"external/outside.txt","content":"changed"}"#,
        )
        .unwrap();
        assert!(operation.execute(dir, &root).is_err());
        assert_eq!(
            std::fs::read_to_string(external.path().join("outside.txt")).unwrap(),
            "outside"
        );
    }
}
