//! Explicit real-machine metadata coverage. No document contents are opened.
use super::*;
use std::{
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};

#[test]
#[ignore = "explicit ordinary whole-machine metadata discovery/cancellation smoke test"]
fn ordinary_discovery_publishes_results_and_cancels_without_service() {
    let cancel = AtomicBool::new(false);
    let started = Instant::now();
    let locations = discovery::discover(&[], &cancel).unwrap();
    assert!(!locations.is_empty());
    let identities = locations
        .iter()
        .map(|v| &v.identity)
        .collect::<std::collections::HashSet<_>>();
    assert_eq!(identities.len(), locations.len());
    for location in locations.iter().filter(|v| !v.remote) {
        assert!(location.root.is_absolute());
        assert_eq!(
            discovery::volume_id(&location.root).as_ref(),
            Some(&location.identity)
        );
        assert!(std::fs::metadata(&location.root).unwrap().is_dir());
    }
    println!(
        "ORDINARY_DISCOVERY scopes={} ntfs={} elapsed_ms={}",
        locations.len(),
        locations.iter().filter(|v| v.fast).count(),
        started.elapsed().as_millis()
    );
    let base =
        crate::test_temp_dir().join(format!("toolknit-auto-ordinary-{}", std::process::id()));
    std::fs::create_dir(&base).unwrap();
    struct Cleanup(PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _cleanup = Cleanup(base.clone());
    let policy = scope_policy::Policy::automatic(&base)
        .unwrap()
        .with_volumes(
            locations
                .iter()
                .filter(|v| !v.remote)
                .map(|v| (v.root.clone(), v.identity.clone()))
                .collect(),
        );
    let engine = index::Index::new(base.join("file-search/index.sqlite"));
    let scan_started = Instant::now();
    engine
        .start_policy(
            locations.iter().map(|v| v.root.clone()).collect(),
            false,
            policy.clone(),
        )
        .unwrap();
    // Stop after the first useful batch. This verifies the fallback and cancel
    // path, without pretending to measure complete accelerated coverage.
    let until = Instant::now() + Duration::from_secs(30);
    loop {
        let status = engine.status();
        assert!(status.error.is_none(), "{:?}", status.error);
        if status.indexed >= 256 || status.phase == "ready" {
            println!(
                "ORDINARY_FIRST_BATCH ms={} indexed={} phase={}",
                scan_started.elapsed().as_millis(),
                status.indexed,
                status.phase
            );
            assert!(status.indexed > 0 && !status.accelerated);
            break;
        }
        assert!(Instant::now() < until, "ordinary first batch deadline");
        std::thread::sleep(Duration::from_millis(25));
    }
    {
        let catalog = engine.shared.catalog.read().unwrap();
        assert!(catalog.entries.iter().all(|e| !policy.excludes(&e.path)));
    }
    let stop_started = Instant::now();
    engine.stop();
    engine.clear().unwrap();
    println!("ORDINARY_CANCEL ms={}", stop_started.elapsed().as_millis());
    assert!(stop_started.elapsed() < Duration::from_secs(10));
    assert!(engine.shared.catalog.read().unwrap().entries.is_empty());
    assert!(!base.join("file-search/index.sqlite").exists());
}

#[test]
#[ignore = "requires reviewed installed service and explicit whole-machine metadata test"]
fn automatic_discovery_indexes_local_volumes_and_resumes() {
    assert_eq!(
        std::env::var("TOOLKNIT_TEST_NTFS_SERVICE").as_deref(),
        Ok("1")
    );
    let cancel = Arc::new(AtomicBool::new(false));
    let started = Instant::now();
    let locations = discovery::discover(&[], &cancel).unwrap();
    println!(
        "AUTO_DISCOVERY scopes={} accelerated_volumes={} elapsed_ms={}",
        locations.len(),
        locations.iter().filter(|v| v.fast).count(),
        started.elapsed().as_millis()
    );
    assert!(!locations.is_empty());
    let base =
        crate::test_temp_dir().join(format!("toolknit-auto-index-test-{}", std::process::id()));
    std::fs::create_dir(&base).unwrap();
    struct Cleanup(PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _cleanup = Cleanup(base.clone());
    let policy = scope_policy::Policy::automatic(&base)
        .unwrap()
        .with_volumes(
            locations
                .iter()
                .filter(|v| !v.remote)
                .map(|v| (v.root.clone(), v.identity.clone()))
                .collect(),
        );
    let roots = locations.iter().map(|v| v.root.clone()).collect::<Vec<_>>();
    let engine = index::Index::new(base.join("file-search/index.sqlite"));
    engine
        .start_policy(roots.clone(), true, policy.clone())
        .unwrap();
    let mut first = None;
    let until = Instant::now() + Duration::from_secs(360);
    loop {
        let status = engine.status();
        if first.is_none() && status.indexed > 0 {
            first = Some(started.elapsed().as_millis());
            println!("AUTO_FIRST_RESULTS ms={}", first.unwrap());
        }
        if ["ready", "partial", "error"].contains(&status.phase.as_str()) {
            println!("AUTO_INDEX elapsed_ms={} count={} skipped={} phase={} accelerated={} acceleration_error={:?}", started.elapsed().as_millis(), status.indexed, status.skipped, status.phase, status.accelerated, status.acceleration_error);
            assert!(status.error.is_none(), "{:?}", status.error);
            assert!(
                status.acceleration_error.is_none(),
                "{:?}",
                status.acceleration_error
            );
            break;
        }
        assert!(
            Instant::now() < until,
            "whole-machine metadata indexing exceeded deadline"
        );
        std::thread::sleep(Duration::from_millis(250));
    }
    {
        let catalog = engine.shared.catalog.read().unwrap();
        assert!(!catalog.entries.is_empty());
        assert!(catalog.entries.iter().all(|e| !policy.excludes(&e.path)));
        for location in locations.iter().filter(|v| !v.remote) {
            assert!(
                catalog
                    .entries
                    .iter()
                    .any(|e| e.path.starts_with(&location.root)),
                "online local scope returned no visible files"
            );
        }
        let query = query::Query {
            text: "合同".into(),
            ..Default::default()
        };
        let began = Instant::now();
        let result = query::search(&catalog.entries, &query, 50, || false).unwrap();
        println!(
            "AUTO_QUERY ms={} rows={}",
            began.elapsed().as_millis(),
            result.rows.len()
        );
    }
    engine.stop();
    // Reopen the same cache and protocol checkpoint without any installation.
    let resume = Instant::now();
    engine.start_policy(roots, true, policy).unwrap();
    let until = Instant::now() + Duration::from_secs(180);
    loop {
        let status = engine.status();
        if ["ready", "partial", "error"].contains(&status.phase.as_str()) {
            println!(
                "AUTO_RESUME ms={} count={} phase={}",
                resume.elapsed().as_millis(),
                status.indexed,
                status.phase
            );
            assert!(status.error.is_none() && status.acceleration_error.is_none());
            break;
        }
        assert!(Instant::now() < until, "cache resume deadline");
        std::thread::sleep(Duration::from_millis(200));
    }
    engine.clear().unwrap();
}

#[test]
#[ignore = "requires an authenticated, writable SMB test share and a built desktop helper"]
fn remote_smb_index_tracks_changes_and_recovers() {
    use std::fs;
    use std::path::{Component, Prefix};

    fn wait_for(label: &str, seconds: u64, mut ready: impl FnMut() -> bool) {
        let started = Instant::now();
        while !ready() {
            assert!(
                started.elapsed() < Duration::from_secs(seconds),
                "{label} timed out"
            );
            std::thread::sleep(Duration::from_millis(100));
        }
        println!("SMB {label} ms={}", started.elapsed().as_millis());
    }

    let share =
        PathBuf::from(std::env::var_os("TOOLKNIT_TEST_SMB_SHARE").expect("specify a test share"));
    assert!(
        matches!(share.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::UNC(..)))
    );
    assert!(!share
        .components()
        .any(|c| matches!(c, Component::ParentDir)));
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let name = format!("toolknit-smb-{}-{nonce}", std::process::id());
    let remote = share.join(&name);
    let local = crate::test_temp_dir().join(&name);
    const REMOTE_FILES: [&str; 3] = ["tkseed.txt", "tkadded.txt", "tkrenamed.txt"];
    struct Fixture(PathBuf, &'static [&'static str]);
    impl Drop for Fixture {
        fn drop(&mut self) {
            for name in self.1 {
                let _ = fs::remove_file(self.0.join(name));
            }
            let _ = fs::remove_dir(&self.0);
        }
    }
    fs::create_dir(&remote).unwrap();
    let _remote_fixture = Fixture(remote.clone(), &REMOTE_FILES);
    fs::create_dir(&local).unwrap();
    let _local_fixture = Fixture(local.clone(), &["tklocal.txt"]);
    let cache = local.join("cache");
    fs::create_dir(&cache).unwrap();
    let _cache_fixture = Fixture(
        cache.clone(),
        &["index.sqlite", "index.sqlite-shm", "index.sqlite-wal"],
    );
    fs::write(remote.join("tkseed.txt"), b"SMB test fixture").unwrap();
    let engine = index::Index::new(cache.join("index.sqlite"));
    engine.start(vec![remote.clone(), local.clone()]).unwrap();

    let result = |term: &str| {
        let catalog = engine.shared.catalog.read().unwrap();
        let query = query::Query {
            text: term.into(),
            ..Default::default()
        };
        let results = query::search(&catalog.entries, &query, 10, || false).unwrap();
        results
            .rows
            .iter()
            .find(|row| row.name.strip_suffix(".txt") == Some(term))
            .map(|row| row.stale)
    };
    let wait_for_change = |label: &str, old: Option<&str>, new: Option<&str>| {
        let started = Instant::now();
        if std::env::var_os("TOOLKNIT_TEST_SMB_REFRESH").is_some() {
            engine
                .shared
                .repair_requested
                .store(true, Ordering::Release);
        }
        wait_for(label, 80, || {
            let pending = old.and_then(result).is_some()
                || new.is_some_and(|term| result(term) != Some(false));
            assert!(
                !pending || started.elapsed() < Duration::from_secs(75),
                "{label} did not converge: old={:?}, new={:?}, status={}",
                old.and_then(result),
                new.and_then(result),
                serde_json::to_string(&engine.status()).unwrap()
            );
            !pending
        });
    };
    wait_for("initial", 45, || {
        result("tkseed") == Some(false) && engine.status().phase == "ready"
    });
    if std::env::var_os("TOOLKNIT_TEST_SMB_RECOVERY_ONLY").is_none() {
        let cycles = std::env::var("TOOLKNIT_TEST_SMB_CYCLES")
            .ok()
            .map(|value| value.parse::<usize>().expect("SMB cycles must be a number"))
            .unwrap_or(1);
        assert!((1..=20).contains(&cycles));
        for cycle in 1..=cycles {
            println!("SMB cycle={cycle}");
            let mutation = Instant::now();
            fs::write(remote.join("tkadded.txt"), b"SMB test fixture").unwrap();
            println!("SMB_WRITE elapsed_ms={}", mutation.elapsed().as_millis());
            wait_for_change("create", None, Some("tkadded"));
            let mutation = Instant::now();
            fs::rename(remote.join("tkadded.txt"), remote.join("tkrenamed.txt")).unwrap();
            println!("SMB_RENAME elapsed_ms={}", mutation.elapsed().as_millis());
            wait_for_change("rename", Some("tkadded"), Some("tkrenamed"));
            let mutation = Instant::now();
            fs::remove_file(remote.join("tkrenamed.txt")).unwrap();
            println!("SMB_DELETE elapsed_ms={}", mutation.elapsed().as_millis());
            wait_for_change("delete", Some("tkrenamed"), None);
        }
    }

    if let Some(control) = std::env::var_os("TOOLKNIT_TEST_SMB_CONTROL").map(PathBuf::from) {
        fs::write(control.join("online-done"), b"").unwrap();
        wait_for("outage-start", 90, || control.join("blocked").is_file());
        engine
            .shared
            .repair_requested
            .store(true, Ordering::Release);
        fs::write(local.join("tklocal.txt"), b"local test fixture").unwrap();
        wait_for("local-during-outage", 10, || {
            result("tklocal") == Some(false)
        });
        wait_for("offline-stale", 90, || {
            result("tkseed") == Some(true)
                && engine
                    .status()
                    .unavailable
                    .iter()
                    .any(|path| PathBuf::from(path) == remote)
        });
        fs::write(control.join("offline-observed"), b"").unwrap();
        wait_for("outage-end", 90, || control.join("restored").is_file());
        wait_for("automatic-recovery", 70, || {
            result("tkseed") == Some(false) && engine.status().unavailable.is_empty()
        });
    }
    assert!(engine.status().error.is_none());
    engine.clear().unwrap();
    fs::remove_file(remote.join("tkseed.txt")).unwrap();
    fs::remove_dir(&remote).unwrap();
}
