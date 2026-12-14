use rusqlite::{params, Connection, Transaction};
use serde_json::{json, Value};
use std::collections::BTreeSet;

// Two Unicode scalar values, ASCII-folded to match SQLite lower(). Bound the
// postings per document; larger vocabularies keep an explicit exact-scan path.
const MAX_GRAMS: usize = 4096;
fn grams(value: &str) -> (BTreeSet<i64>, bool) {
    let mut result = BTreeSet::new();
    let mut previous = None;
    for ch in value.chars().map(|ch| ch.to_ascii_lowercase()) {
        if let Some(left) = previous {
            result.insert(((left as i64) << 21) | ch as i64);
            if result.len() > MAX_GRAMS {
                result.pop_last();
                return (result, false);
            }
        }
        previous = Some(ch);
    }
    (result, true)
}

pub(super) fn index(tx: &Transaction<'_>, id: i64, name: &str, text: &str) -> rusqlite::Result<()> {
    let (mut terms, text_complete) = grams(text);
    let (name_terms, name_complete) = grams(name);
    terms.extend(name_terms);
    let complete = text_complete && name_complete && terms.len() <= MAX_GRAMS;
    tx.execute("DELETE FROM document_grams WHERE doc=?1", [id])?;
    let mut insert = tx.prepare_cached("INSERT INTO document_grams(gram,doc) VALUES(?1,?2)")?;
    for gram in terms.into_iter().take(MAX_GRAMS) {
        insert.execute(params![gram, id])?;
    }
    tx.execute(
        "INSERT OR REPLACE INTO document_gram_state(doc,complete) VALUES(?1,?2)",
        params![id, complete],
    )?;
    Ok(())
}

pub(super) fn schema(connection: &Connection) -> rusqlite::Result<()> {
    connection.execute_batch("CREATE TABLE IF NOT EXISTS document_grams(gram INTEGER NOT NULL,doc INTEGER NOT NULL,PRIMARY KEY(gram,doc)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS document_grams_doc ON document_grams(doc);
      CREATE TABLE IF NOT EXISTS document_gram_state(doc INTEGER PRIMARY KEY,complete INTEGER NOT NULL);
      CREATE TRIGGER IF NOT EXISTS document_grams_delete AFTER DELETE ON documents BEGIN
        DELETE FROM document_grams WHERE doc=old.rowid;
        DELETE FROM document_gram_state WHERE doc=old.rowid;
      END;
      CREATE TRIGGER IF NOT EXISTS document_grams_update AFTER UPDATE OF name,text ON documents BEGIN
        DELETE FROM document_grams WHERE doc=old.rowid;
        DELETE FROM document_gram_state WHERE doc=old.rowid;
      END;")
}

pub(super) fn migration_status(connection: &Connection) -> rusqlite::Result<Value> {
    let (total, completed): (i64, i64) = connection.query_row(
        "SELECT count(*),count(s.doc) FROM documents d LEFT JOIN document_gram_state s ON s.doc=d.rowid",
        [], |row| Ok((row.get(0)?, row.get(1)?)))?;
    Ok(json!({"total":total,"completed":completed,"pending":total-completed}))
}

// A caller schedules one bounded batch at a time. Its committed gram_state rows
// are the durable checkpoint, so cancellation/exit needs no process-local state.
pub(super) fn migrate_batch(connection: &mut Connection) -> rusqlite::Result<Value> {
    // Hold the write reservation before reading payloads: a concurrent update
    // cannot slip between reading old text and publishing its gram checkpoint.
    let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let pending = {
        let mut stmt = tx.prepare("SELECT d.rowid,d.name,d.text FROM documents d LEFT JOIN document_gram_state s ON s.doc=d.rowid WHERE s.doc IS NULL ORDER BY d.rowid LIMIT 8")?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    let processed = pending.len();
    for (id, name, text) in pending {
        index(&tx, id, &name, &text)?;
    }
    tx.commit()?;
    let mut status = migration_status(connection)?;
    status["processed"] = json!(processed);
    Ok(status)
}

#[cfg(test)]
fn ensure(connection: &mut Connection) -> rusqlite::Result<()> {
    schema(connection)?;
    while migration_status(connection)?["pending"]
        .as_i64()
        .unwrap_or(0)
        > 0
    {
        migrate_batch(connection)?;
    }
    Ok(())
}

pub(super) fn find(connection: &Connection, query: &str) -> rusqlite::Result<Value> {
    let (terms, _) = grams(query);
    let mut rarest = None;
    // One rare gram is enough for a superset of literal substring matches.
    // Exact verification below prevents cross-field and out-of-order matches.
    for gram in terms.iter().take(12) {
        let count: i64 = connection.query_row(
            "SELECT count(*) FROM document_grams WHERE gram=?1",
            [gram],
            |row| row.get(0),
        )?;
        if rarest.is_none_or(|(_, best)| count < best) {
            rarest = Some((*gram, count));
        }
        if count == 0 {
            break;
        }
    }
    let total: i64 =
        connection.query_row("SELECT count(*) FROM document_gram_state", [], |row| {
            row.get(0)
        })?;
    // Old/unmigrated documents must not disappear from query results. Until
    // all checkpoints exist, preserve the original exact scan and ordering.
    let pending = migration_status(connection)?["pending"]
        .as_i64()
        .unwrap_or(0);
    let indexed = pending == 0 && rarest.is_some_and(|(_, count)| count <= total / 2);
    let gram = rarest.map(|(gram, _)| gram).unwrap_or(-1);
    find_with_plan(connection, query, indexed, gram)
}

fn find_with_plan(
    connection: &Connection,
    query: &str,
    indexed: bool,
    gram: i64,
) -> rusqlite::Result<Value> {
    // Common terms and one-character queries are cheaper as direct scans.
    // A different connection can invalidate a checkpoint after plan selection.
    // Include missing as well as incomplete checkpoints in this same SELECT's
    // snapshot, never trusting the earlier migration_status as a query filter.
    let candidates = if indexed {
        "(rowid IN (SELECT doc FROM document_grams WHERE gram=?2) OR rowid NOT IN (SELECT doc FROM document_gram_state WHERE complete=1)) AND"
    } else {
        "?2 IS NOT NULL AND"
    };
    let sql = format!("SELECT path,name,substr(text,max(1,instr(lower(text),lower(?1))-70),220),truncated
      FROM documents WHERE {candidates} (instr(lower(text),lower(?1))>0 OR instr(lower(name),lower(?1))>0)
      ORDER BY instr(lower(name),lower(?1))>0 DESC,name,path LIMIT 101");
    let mut stmt = connection.prepare(&sql)?;
    let mut rows = stmt.query_map(params![query,gram], |row| Ok(json!({"path":row.get::<_,String>(0)?,"name":row.get::<_,String>(1)?,"snippet":row.get::<_,String>(2)?,"truncated":row.get::<_,bool>(3)?})))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let limited = rows.len() > 100;
    rows.truncate(100);
    Ok(json!({"results":rows,"limited":limited}))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn database() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch("CREATE TABLE documents(path TEXT PRIMARY KEY,name TEXT,text TEXT,truncated INTEGER);").unwrap();
        connection
    }
    #[test]
    fn migrates_unicode_literal_queries_and_bounds_unusual_vocabularies() {
        let mut connection = database();
        connection
            .execute(
                "INSERT INTO documents VALUES('one','ABC合同.txt','中文合同 100% _ AbC 😀文档',0)",
                [],
            )
            .unwrap();
        let large: String = (0x4000..0x6000).filter_map(char::from_u32).collect();
        connection
            .execute(
                "INSERT INTO documents VALUES('two','large.txt',?1,0)",
                [&format!("{large}末尾合同")],
            )
            .unwrap();
        ensure(&mut connection).unwrap();
        for query in [
            "文", "中", "a", "😀", "中文", "合同", "abc", "0%", "% _", "😀文", "末尾",
        ] {
            let expected: i64 = connection.query_row("SELECT count(*) FROM documents WHERE instr(lower(text),lower(?1))>0 OR instr(lower(name),lower(?1))>0", [query], |row|row.get(0)).unwrap();
            assert_eq!(
                find(&connection, query).unwrap()["results"]
                    .as_array()
                    .unwrap()
                    .len() as i64,
                expected,
                "{query}"
            );
        }
        assert_eq!(
            find(&connection, "%%").unwrap()["results"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        let count: i64 = connection
            .query_row(
                "SELECT count(*) FROM document_grams WHERE doc=2",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(count <= MAX_GRAMS as i64);
        connection
            .execute("DELETE FROM documents WHERE path='two'", [])
            .unwrap();
        assert_eq!(
            find(&connection, "末尾").unwrap()["results"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        let count: i64 = connection
            .query_row(
                "SELECT count(*) FROM document_grams WHERE doc=2",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);
        let tx = connection.transaction().unwrap();
        tx.execute("UPDATE documents SET text='替换正文' WHERE path='one'", [])
            .unwrap();
        index(&tx, 1, "ABC合同.txt", "替换正文").unwrap();
        tx.commit().unwrap();
        assert_eq!(
            find(&connection, "中文").unwrap()["results"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        assert_eq!(
            find(&connection, "替换").unwrap()["results"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn bounded_migration_keeps_unmigrated_updates_and_deletes_searchable() {
        let mut connection = database();
        for i in 0..25 {
            connection
                .execute(
                    "INSERT INTO documents VALUES(?1,?2,?3,0)",
                    params![
                        format!("file-{i}"),
                        format!("文件-{i}"),
                        format!("正文 罕见合同 {i}")
                    ],
                )
                .unwrap();
        }
        schema(&connection).unwrap();
        assert_eq!(migration_status(&connection).unwrap()["pending"], 25);
        assert_eq!(
            find(&connection, "罕见").unwrap()["results"]
                .as_array()
                .unwrap()
                .len(),
            25
        );
        assert_eq!(migrate_batch(&mut connection).unwrap()["processed"], 8);
        // A rarer term would otherwise incorrectly hide uncheckpointed rows.
        assert_eq!(
            find(&connection, "罕见").unwrap()["results"]
                .as_array()
                .unwrap()
                .len(),
            25
        );
        connection
            .execute(
                "UPDATE documents SET text='替换正文' WHERE path='file-0'",
                [],
            )
            .unwrap();
        connection
            .execute("DELETE FROM documents WHERE path='file-1'", [])
            .unwrap();
        assert_eq!(migration_status(&connection).unwrap()["completed"], 6);
        assert_eq!(
            find(&connection, "替换").unwrap()["results"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        while migration_status(&connection).unwrap()["pending"]
            .as_i64()
            .unwrap()
            > 0
        {
            migrate_batch(&mut connection).unwrap();
        }
        assert_eq!(
            find(&connection, "罕见").unwrap()["results"]
                .as_array()
                .unwrap()
                .len(),
            23
        );
        assert_eq!(
            find(&connection, "替换").unwrap()["results"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn interrupted_file_migration_resumes_and_rolls_back_failed_batches() {
        let directory =
            crate::test_temp_dir().join(format!("index-migration-resume-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let file = directory.join("index.sqlite");
        let mut connection = Connection::open(&file).unwrap();
        connection.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE documents(path TEXT PRIMARY KEY,name TEXT,text TEXT,truncated INTEGER);").unwrap();
        for i in 0..20 {
            connection
                .execute(
                    "INSERT INTO documents VALUES(?1,'旧文档','恢复合同',0)",
                    [format!("file-{i}")],
                )
                .unwrap();
        }
        schema(&connection).unwrap();
        assert_eq!(migrate_batch(&mut connection).unwrap()["completed"], 8);
        drop(connection); // Exit/cancel after a committed checkpoint.
        let mut resumed = Connection::open(&file).unwrap();
        schema(&resumed).unwrap();
        assert_eq!(migration_status(&resumed).unwrap()["completed"], 8);
        // Simulate a damaged row mid-batch. The earlier row in the transaction
        // must not gain a checkpoint when reading the batch fails.
        resumed
            .execute("UPDATE documents SET text=x'ff' WHERE path='file-9'", [])
            .unwrap();
        assert!(migrate_batch(&mut resumed).is_err());
        assert_eq!(migration_status(&resumed).unwrap()["completed"], 8);
        resumed
            .execute(
                "UPDATE documents SET text='已修复合同' WHERE path='file-9'",
                [],
            )
            .unwrap();
        while migration_status(&resumed).unwrap()["pending"]
            .as_i64()
            .unwrap()
            > 0
        {
            migrate_batch(&mut resumed).unwrap();
        }
        assert_eq!(
            find(&resumed, "合同").unwrap()["results"]
                .as_array()
                .unwrap()
                .len(),
            20
        );
        drop(resumed);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn stale_index_plan_includes_rows_invalidated_by_another_connection() {
        let directory =
            crate::test_temp_dir().join(format!("index-migration-race-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let file = directory.join("index.sqlite");
        let mut reader = Connection::open(&file).unwrap();
        reader.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE documents(path TEXT PRIMARY KEY,name TEXT,text TEXT,truncated INTEGER);").unwrap();
        for i in 0..24 {
            reader
                .execute(
                    "INSERT INTO documents VALUES(?1,'文档',?2,0)",
                    params![
                        format!("file-{i}"),
                        if i == 0 {
                            "罕见合同"
                        } else {
                            "正常正文"
                        }
                    ],
                )
                .unwrap();
        }
        ensure(&mut reader).unwrap();
        // Freeze the rare-gram plan that find() computed before a writer runs.
        let gram = *grams("罕见").0.first().unwrap();
        assert_eq!(migration_status(&reader).unwrap()["pending"], 0);
        let writer = Connection::open(&file).unwrap();
        writer
            .execute(
                "UPDATE documents SET text='新增罕见合同' WHERE path='file-23'",
                [],
            )
            .unwrap();
        writer
            .execute("DELETE FROM documents WHERE path='file-0'", [])
            .unwrap();
        let response = find_with_plan(&reader, "罕见", true, gram).unwrap();
        assert_eq!(response["results"].as_array().unwrap().len(), 1);
        assert_eq!(response["results"][0]["path"], "file-23");
        drop(writer);
        drop(reader);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    #[ignore = "file-backed cold migration benchmark; run explicitly"]
    fn benchmark_old_index_file_migration_5000() {
        use std::time::Instant;
        let directory =
            crate::test_temp_dir().join(format!("index-migration-5000-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let file = directory.join("old-index.sqlite");
        let mut connection = Connection::open(&file).unwrap();
        connection.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE documents(path TEXT PRIMARY KEY,name TEXT,text TEXT,truncated INTEGER);").unwrap();
        let tx = connection.transaction().unwrap();
        for i in 0..5000 {
            let text = format!(
                "{} 文档编号{i} {}",
                "项目记录 ordinary text ".repeat(300),
                if i == 4999 {
                    "罕见合同"
                } else {
                    "正常正文"
                }
            );
            tx.execute(
                "INSERT INTO documents VALUES(?1,?2,?3,0)",
                params![format!("file-{i}"), format!("文档-{i}"), text],
            )
            .unwrap();
        }
        tx.commit().unwrap();
        connection
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
            .unwrap();
        drop(connection);
        let before = std::fs::metadata(&file).unwrap().len();
        let mut connection = Connection::open(&file).unwrap();
        let cold = Instant::now();
        schema(&connection).unwrap();
        let schema_ms = cold.elapsed().as_secs_f64() * 1000.0;
        let query = Instant::now();
        let first = find(&connection, "罕见").unwrap();
        let first_search_ms = query.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(first["results"].as_array().unwrap().len(), 1);
        let started = Instant::now();
        let mut batches = 0;
        let mut slowest = 0.0_f64;
        while migration_status(&connection).unwrap()["pending"]
            .as_i64()
            .unwrap()
            > 0
        {
            let batch = Instant::now();
            let status = migrate_batch(&mut connection).unwrap();
            slowest = slowest.max(batch.elapsed().as_secs_f64() * 1000.0);
            batches += 1;
            assert!(status["processed"].as_u64().unwrap() <= 8);
        }
        let migration_ms = started.elapsed().as_secs_f64() * 1000.0;
        let db_bytes = std::fs::metadata(&file).unwrap().len();
        let wal_bytes = std::fs::metadata(format!("{}-wal", file.display()))
            .map(|m| m.len())
            .unwrap_or(0);
        let warm = Instant::now();
        let optimized = find(&connection, "罕见").unwrap();
        let optimized_search_ms = warm.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(first, optimized);
        connection
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
            .unwrap();
        let checkpointed_bytes = std::fs::metadata(&file).unwrap().len();
        let report = json!({"documents":5000,"fixture":"file SQLite WAL, repeated 300-line synthetic text, initial gram migration; OS cache not evicted",
            "schema_ms":schema_ms,"first_exact_search_ms":first_search_ms,"migration_ms":migration_ms,"batches":batches,"slowest_batch_ms":slowest,
            "optimized_search_ms":optimized_search_ms,"old_db_bytes":before,"migrated_db_bytes":db_bytes,"migrated_wal_bytes":wal_bytes,"checkpointed_db_bytes":checkpointed_bytes});
        println!("MIGRATION_BENCHMARK {}", report);
        std::fs::write(
            directory.join("report.json"),
            serde_json::to_vec_pretty(&report).unwrap(),
        )
        .unwrap();
        drop(connection);
    }

    #[test]
    #[ignore = "scale benchmark; run explicitly"]
    fn benchmark_content_search_scales() {
        use std::time::Instant;
        for size in [100, 1000, 5000] {
            let mut connection = database();
            let tx = connection.transaction().unwrap();
            for i in 0..size {
                let text = format!(
                    "{} 文档编号{i} {}",
                    "项目记录 ordinary text ".repeat(300),
                    if i == size - 1 {
                        "罕见合同"
                    } else {
                        "正常正文"
                    }
                );
                tx.execute(
                    "INSERT INTO documents VALUES(?1,?2,?3,0)",
                    params![format!("file-{i}"), format!("document-{i}"), text],
                )
                .unwrap();
            }
            tx.commit().unwrap();
            ensure(&mut connection).unwrap();
            for query in ["罕见", "does-not-exist", "项目"] {
                let mut baseline = Vec::new();
                let mut indexed = Vec::new();
                for _ in 0..9 {
                    let start = Instant::now();
                    // Compare the same snippets, ordering and result limit as the
                    // original search, rather than a count-only full scan.
                    let mut stmt=connection.prepare("SELECT path,name,substr(text,max(1,instr(lower(text),lower(?1))-70),220),truncated FROM documents WHERE instr(lower(text),lower(?1))>0 OR instr(lower(name),lower(?1))>0 ORDER BY instr(lower(name),lower(?1))>0 DESC,name,path LIMIT 101").unwrap();
                    let mut expected=stmt.query_map([query],|row|Ok(json!({"path":row.get::<_,String>(0)?,"name":row.get::<_,String>(1)?,"snippet":row.get::<_,String>(2)?,"truncated":row.get::<_,bool>(3)?}))).unwrap().collect::<rusqlite::Result<Vec<_>>>().unwrap();
                    expected.truncate(100);
                    baseline.push(start.elapsed().as_secs_f64() * 1000.0);
                    let start = Instant::now();
                    let actual = find(&connection, query).unwrap();
                    indexed.push(start.elapsed().as_secs_f64() * 1000.0);
                    assert_eq!(actual["results"], json!(expected));
                }
                baseline.sort_by(f64::total_cmp);
                indexed.sort_by(f64::total_cmp);
                println!("documents={size} query={query} baseline_p50_ms={:.3} baseline_p95_ms={:.3} indexed_p50_ms={:.3} indexed_p95_ms={:.3}",baseline[4],baseline[8],indexed[4],indexed[8]);
            }
        }
    }
}
