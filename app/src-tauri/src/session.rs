//! One run of the launcher (bin/claude-restyle.js) in a pseudo-terminal.
//!
//! Claude Code only starts its interface on a terminal, so it gets one that
//! nobody looks at: what it draws there is read and dropped, and the page it
//! serves is what the window shows. The launcher's own lines say where the
//! page is, or why there is none.

use std::io::Read;
use std::path::Path;

use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};

use crate::shell_env;

const PREFIX: &str = "claude-restyle: ";
const PAGE: &str = "claude-restyle: http://127.0.0.1:";
/// The launcher says this when the hook cannot be used and it runs plain claude.
const PLAIN: &str = "starting plain claude instead";
/// How much output is kept while waiting for the launcher to say where the page is.
const KEPT: usize = 64 * 1024;

pub enum Update {
    /// The page is, or soon will be, served on this port of 127.0.0.1.
    Page(u16),
    /// There will be no page; the text says why.
    Failed(String),
    /// The session had a page and has now finished.
    Ended,
}

/// A running session. Dropping it stops Claude Code.
pub struct Session {
    killer: Box<dyn ChildKiller + Send + Sync>,
    _terminal: Box<dyn MasterPty + Send>,
}

impl Drop for Session {
    fn drop(&mut self) {
        // The launcher passes the hangup on to claude. An error here means it has already gone.
        let _ = self.killer.kill();
    }
}

pub fn start(node: &Path, launcher: &Path, folder: &Path, resume: bool, tell: impl Fn(Update) + Send + 'static) -> Result<Session, String> {
    let pty = native_pty_system()
        .openpty(PtySize { rows: 40, cols: 120, pixel_width: 0, pixel_height: 0 })
        .map_err(|error| format!("Could not open a terminal for Claude Code: {error}"))?;

    let mut command = CommandBuilder::new(node);
    command.arg(launcher);
    command.arg("--ui-no-open");
    if resume {
        command.arg("--continue");
    }
    command.cwd(folder);
    command.env_clear();
    for (name, value) in shell_env::get() {
        command.env(name, value);
    }
    // Claude Code picks its colours from these, and the theme's rules are written for full colour.
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");

    let mut child = pty.slave.spawn_command(command).map_err(|error| format!("Could not start {}: {error}", node.display()))?;
    drop(pty.slave);
    let killer = child.clone_killer();
    let mut stopper = child.clone_killer();
    let mut output = pty.master.try_clone_reader().map_err(|error| format!("Could not read from Claude Code's terminal: {error}"))?;

    std::thread::spawn(move || {
        let mut kept = String::new();
        let mut has_page = false;
        let mut failed = false;
        let mut bytes = [0u8; 8192];
        // Reading must go on for as long as the session runs, or Claude Code would block on a full terminal.
        while let Ok(count) = output.read(&mut bytes) {
            if count == 0 {
                break;
            }
            if has_page || failed {
                continue;
            }
            kept.push_str(&String::from_utf8_lossy(&bytes[..count]));
            if let Some(port) = page_port(&kept) {
                has_page = true;
                tell(Update::Page(port));
            } else if kept.contains(PLAIN) {
                failed = true;
                tell(Update::Failed(launcher_lines(&kept)));
                let _ = stopper.kill();
            } else if kept.len() > KEPT {
                kept.drain(..kept.len() - KEPT / 2);
            }
        }
        let _ = child.wait();
        if has_page {
            tell(Update::Ended);
        } else if !failed {
            tell(Update::Failed(launcher_lines(&kept)));
        }
    });

    Ok(Session { killer, _terminal: pty.master })
}

/// The port in the launcher's "claude-restyle: http://127.0.0.1:4777/" line, once the whole line is there.
fn page_port(output: &str) -> Option<u16> {
    let rest = &output[output.find(PAGE)? + PAGE.len()..];
    let digits = rest.find(|character: char| !character.is_ascii_digit())?;
    rest[..digits].parse().ok()
}

/// What the launcher itself said, without its prefix. If it said nothing, the end of the output.
fn launcher_lines(output: &str) -> String {
    let lines: Vec<&str> = output.lines().map(str::trim).filter(|line| !line.is_empty()).collect();
    let own: Vec<&str> = lines.iter().filter_map(|line| line.strip_prefix(PREFIX)).filter(|line| !line.contains(PLAIN)).collect();
    if !own.is_empty() {
        let mut said = own.clone();
        said.dedup();
        return said.join("\n");
    }
    if lines.is_empty() {
        return "Claude Code did not start, and said nothing about why.".into();
    }
    lines[lines.len().saturating_sub(8)..].join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_port_only_when_the_line_is_whole() {
        assert_eq!(page_port("claude-restyle: http://127.0.0.1:47"), None);
        assert_eq!(page_port("claude-restyle: http://127.0.0.1:4779/\r\nclaude-restyle: the look is ~/x"), Some(4779));
        assert_eq!(page_port("claude-restyle: http://127.0.0.1:4777/?token=abc\r\n"), Some(4777));
        assert_eq!(page_port("nothing here"), None);
    }

    #[test]
    fn reports_what_the_launcher_said() {
        let output = "claude-restyle: claude was not found. Install Claude Code first: https://claude.com/claude-code\r\n";
        assert_eq!(launcher_lines(output), "claude was not found. Install Claude Code first: https://claude.com/claude-code");
        let plain = "claude-restyle: the hook did not load.\r\nclaude-restyle: starting plain claude instead.\r\n";
        assert_eq!(launcher_lines(plain), "the hook did not load.");
        assert_eq!(launcher_lines("node: bad option\r\n"), "node: bad option");
    }
}
