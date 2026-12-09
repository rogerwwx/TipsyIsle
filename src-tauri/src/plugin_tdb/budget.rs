use super::*;
use std::io::{self, Write};

pub(super) const PACKET: usize = 640 * 1024;
pub(super) const ROWS: usize = 2048;
const MEMORY: usize = 128 * 1024 * 1024;

pub(super) fn ceiling(requested: usize, limit: usize) -> usize {
    if requested == 0 {
        limit
    } else {
        requested.min(limit)
    }
}

pub(super) fn memory(requested: usize) -> usize {
    ceiling(requested, MEMORY)
}

pub(super) fn oversized(committed: bool) -> TriviumError {
    TriviumError::ConsoleResponseTooLarge {
        max_bytes: PACKET,
        committed,
    }
}

struct Limited<'a, W> {
    output: W,
    remaining: &'a mut usize,
}

impl<W: Write> Write for Limited<'_, W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > *self.remaining {
            return Err(io::Error::other("插件数据库响应超过传输上限"));
        }
        let count = self.output.write(bytes)?;
        *self.remaining -= count;
        Ok(count)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.output.flush()
    }
}

pub(super) fn charge(value: &impl Serialize, remaining: &mut usize) -> Result<()> {
    serde_json::to_writer(
        Limited {
            output: io::sink(),
            remaining,
        },
        value,
    )
    .map_err(|_| oversized(false))
}

pub(super) fn encode(value: &Value, committed: bool) -> Result<String> {
    let mut output = Vec::new();
    let mut remaining = PACKET;
    serde_json::to_writer(
        Limited {
            output: &mut output,
            remaining: &mut remaining,
        },
        value,
    )
    .map_err(|_| oversized(committed))?;
    String::from_utf8(output).map_err(|_| invalid("无效的 JSON 编码"))
}
