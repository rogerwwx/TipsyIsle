use super::*;
use std::{fs, os::windows::fs::MetadataExt};

const COUNT: usize = 16;
const BYTES: u64 = 256 * 1024 * 1024;

fn is_id(name: &str) -> bool {
    name.len() == 64
        && name
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn metadata(path: &Path) -> Result<fs::Metadata> {
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_attributes() & 0x400 != 0 {
        return Err(invalid("快照目录不支持重解析点"));
    }
    Ok(metadata)
}

fn writer(owner: &Path) -> Result<fs::File> {
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(owner.join("snapshot-quota.lock"))?;
    file.try_lock()
        .map_err(|_| invalid("该插件正在维护快照，请稍后重试"))?;
    Ok(file)
}

fn entries(path: &Path) -> Result<Vec<PathBuf>> {
    if !path.try_exists()? {
        return Ok(Vec::new());
    }
    metadata(path)?;
    Ok(fs::read_dir(path)?
        .map(|entry| entry.map(|item| item.path()))
        .collect::<std::io::Result<_>>()?)
}

fn size(path: &Path) -> Result<u64> {
    entries(path)?.into_iter().try_fold(0u64, |bytes, entry| {
        let item = metadata(&entry)?;
        if !item.is_file() {
            return Err(invalid("快照制品不是普通文件"));
        }
        Ok(bytes.saturating_add(item.len()))
    })
}

pub(super) fn list(owner: &Path, database: &str) -> Result<Vec<String>> {
    let root = owner.join("snapshots");
    if !root.try_exists()? {
        return Ok(Vec::new());
    }
    metadata(&root)?;
    let mut ids = Vec::new();
    for path in entries(&root.join(hash(database)))? {
        let id = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("");
        if is_id(id) && metadata(&path)?.is_dir() {
            ids.push(id.to_owned());
        }
    }
    ids.sort_unstable();
    Ok(ids)
}

fn usage(root: &Path) -> Result<(usize, u64)> {
    let mut count = 0usize;
    let mut bytes = 0u64;
    for database in entries(root)? {
        for path in entries(&database)? {
            let item = metadata(&path)?;
            if item.is_dir() {
                count += 1;
                bytes = bytes.saturating_add(size(&path)?);
            } else {
                bytes = bytes.saturating_add(item.len());
            }
        }
    }
    Ok((count, bytes))
}

fn check_space(used: u64, additional: u64, limit: u64) -> Result<()> {
    if additional > limit.saturating_sub(used) || used > limit {
        return Err(invalid("该插件的快照空间不足，请删除旧快照"));
    }
    Ok(())
}

pub(super) fn create<T: VectorType + Serialize + DeserializeOwned>(
    owner: &Path,
    directory: &Path,
    dest: &Path,
    db: &mut Database<T>,
    generation: &str,
) -> Result<Value> {
    let _guard = writer(owner)?;
    let root = owner.join("snapshots");
    let (count, bytes) = usage(&root)?;
    if count >= COUNT {
        return Err(invalid("该插件的快照数量已满，请删除旧快照"));
    }
    db.flush()?;
    check_space(bytes, size(directory)?.saturating_add(64 * 1024), BYTES)?;
    fs::create_dir_all(dest.parent().ok_or_else(|| invalid("快照目录无效"))?)?;
    let result = db.create_snapshot(path_str(dest)?, generation)?;
    if let Err(error) = check_space(bytes, size(dest)?, BYTES) {
        fs::remove_dir_all(dest)?;
        return Err(error);
    }
    Ok(json!(result))
}

pub(super) fn delete(owner: &Path, database: &str, id: &str) -> Result<()> {
    if !is_id(id) {
        return Err(invalid("无效的快照 ID"));
    }
    let _guard = writer(owner)?;
    if !list(owner, database)?.iter().any(|item| item == id) {
        return Err(invalid("快照不存在"));
    }
    let parent = owner.join("snapshots").join(hash(database));
    let path = parent.join(id);
    size(&path)?;
    fs::remove_dir_all(path)?;
    let lease = parent.join(format!(".{id}.snapshot.lock"));
    if lease.try_exists()? {
        fs::remove_file(lease)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn byte_limit_counts_persisted_files_across_databases() {
        let root = tempfile::tempdir().unwrap();
        for database in ["first", "second"] {
            let snapshot = root.path().join(hash(database)).join(hash("v1"));
            fs::create_dir_all(&snapshot).unwrap();
            fs::write(snapshot.join("database.tdb"), b"1234").unwrap();
        }
        let (count, bytes) = usage(root.path()).unwrap();
        assert_eq!((count, bytes), (2, 8));
        assert!(check_space(bytes, 2, 10).is_ok());
        assert!(check_space(bytes, 3, 10).is_err());
        assert!(check_space(bytes, u64::MAX, 10).is_err());
    }
}
