//! The environment a terminal would give Claude Code.
//!
//! An app started from the Finder gets almost none of it: PATH is the system's
//! bare one, so there is no node, no claude, and none of the tools Claude Code
//! runs. The user's login shell is asked once for what it would export.

use std::collections::HashMap;
use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

const START: &str = "__RESTYLE_ENV_START__";
const END: &str = "__RESTYLE_ENV_END__";
const PATIENCE: Duration = Duration::from_secs(10);

/// The login shell's environment, or this process's own when the shell did not answer.
pub fn get() -> &'static HashMap<String, String> {
    static ENV: OnceLock<HashMap<String, String>> = OnceLock::new();
    ENV.get_or_init(|| from_login_shell().unwrap_or_else(own_with_usual_folders))
}

/// The first file called `name` on that environment's PATH.
pub fn find(name: &str) -> Option<PathBuf> {
    let path = get().get("PATH")?;
    std::env::split_paths(path).map(|folder| folder.join(name)).find(|file| file.is_file())
}

fn from_login_shell() -> Option<HashMap<String, String>> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    // Start-up files may print anything, so the answer sits between two marks.
    // `env -0` is a program, not shell syntax: the same line works in zsh, bash and fish.
    let script = format!("printf '{START}'; /usr/bin/env -0; printf '{END}'");
    let mut child = Command::new(shell)
        .args(["-ilc", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let reading = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout.read_to_end(&mut bytes).map(|_| bytes)
    });
    let deadline = Instant::now() + PATIENCE;
    while child.try_wait().ok()?.is_none() {
        if Instant::now() > deadline {
            // A start-up file that waits for a keypress never finishes.
            let _ = child.kill();
            return None;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    let bytes = reading.join().ok()?.ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let body = text.split_once(START)?.1.rsplit_once(END)?.0;
    let env: HashMap<String, String> = body
        .split('\0')
        .filter_map(|pair| pair.split_once('='))
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .collect();
    env.contains_key("PATH").then_some(env)
}

fn own_with_usual_folders() -> HashMap<String, String> {
    let mut env: HashMap<String, String> = std::env::vars().collect();
    let home = env.get("HOME").cloned().unwrap_or_default();
    let mut folders: Vec<PathBuf> = env.get("PATH").map(|path| std::env::split_paths(path).collect()).unwrap_or_default();
    for usual in [format!("{home}/.local/bin"), "/opt/homebrew/bin".into(), "/usr/local/bin".into()] {
        if !folders.contains(&PathBuf::from(&usual)) {
            folders.push(usual.into());
        }
    }
    if let Ok(path) = std::env::join_paths(folders) {
        env.insert("PATH".into(), path.to_string_lossy().into_owned());
    }
    env
}
