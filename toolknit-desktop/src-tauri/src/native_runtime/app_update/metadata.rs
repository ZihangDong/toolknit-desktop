use std::time::Duration;

use serde::Deserialize;

use super::InstallScope;
use crate::platform::dependency_download::RESOURCE_ORIGIN;

const GITHUB_API: &str = "https://api.github.com";
const RELEASE_PATH: &str = "/repos/ZihangDong/toolknit-desktop/releases/tags/v";
const MAX_METADATA_BYTES: usize = 512 * 1024;
const MAX_INSTALLER_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Package {
    pub(super) url: String,
    pub(super) bytes: u64,
    pub(super) sha256: [u8; 32],
}

#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    published_at: Option<String>,
    assets: Vec<ReleaseAsset>,
}

#[derive(Deserialize)]
struct ReleaseAsset {
    name: String,
    state: String,
    size: u64,
    digest: Option<String>,
}

pub(super) async fn fetch(
    client: &reqwest::Client,
    version: &str,
    scope: InstallScope,
) -> Result<Option<Package>, &'static str> {
    #[cfg(all(debug_assertions, feature = "qa-devtools"))]
    let test_origin = qa_endpoint()?;
    #[cfg(not(all(debug_assertions, feature = "qa-devtools")))]
    let test_origin: Option<&str> = None;
    let metadata_origin = test_origin.unwrap_or(GITHUB_API);
    let installer_origin = test_origin.unwrap_or(RESOURCE_ORIGIN);
    let mut response = client
        .get(format!("{metadata_origin}{RELEASE_PATH}{version}"))
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .header(reqwest::header::USER_AGENT, "ToolKnit-Desktop-Updater")
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(|_| "update:network")?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err("update:network");
    }
    if response
        .content_length()
        .is_some_and(|bytes| bytes > MAX_METADATA_BYTES as u64)
    {
        return Err("update:integrity");
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "update:network")? {
        if chunk.len() > MAX_METADATA_BYTES - body.len() {
            return Err("update:integrity");
        }
        body.extend_from_slice(&chunk);
    }
    parse_package(&body, version, scope, installer_origin)
}

fn parse_package(
    body: &[u8],
    version: &str,
    scope: InstallScope,
    installer_origin: &str,
) -> Result<Option<Package>, &'static str> {
    let release: GithubRelease = serde_json::from_slice(body).map_err(|_| "update:integrity")?;
    if release.tag_name != format!("v{version}") {
        return Err("update:integrity");
    }
    if release.draft
        || release.prerelease
        || release.published_at.is_none_or(|date| date.is_empty())
    {
        return Ok(None);
    }

    let suffix = match scope {
        InstallScope::CurrentUser => "x64-current-user-setup.exe",
        InstallScope::AllUsers => "x64-setup.exe",
    };
    let expected_name = format!("toolknit-desktop_{version}_{suffix}");
    let mut installers = release
        .assets
        .into_iter()
        .filter(|asset| asset.name == expected_name);
    let Some(asset) = installers.next() else {
        return Ok(None);
    };
    if installers.next().is_some() {
        return Err("update:integrity");
    }
    if asset.state != "uploaded" {
        return Ok(None);
    }
    if !(1..=MAX_INSTALLER_BYTES).contains(&asset.size) {
        return Err("update:integrity");
    }
    let digest = asset
        .digest
        .as_deref()
        .and_then(|value| value.strip_prefix("sha256:"))
        .ok_or("update:integrity")?;
    let mut sha256 = [0; 32];
    hex::decode_to_slice(digest, &mut sha256).map_err(|_| "update:integrity")?;
    Ok(Some(Package {
        url: format!("{installer_origin}/release/v{version}/{expected_name}"),
        bytes: asset.size,
        sha256,
    }))
}

#[cfg(all(debug_assertions, feature = "qa-devtools"))]
pub(super) fn qa_endpoint() -> Result<Option<&'static str>, &'static str> {
    let Some(endpoint) = option_env!("TOOLKNIT_QA_UPDATE_ENDPOINT") else {
        return Ok(None);
    };
    let Some(address) = endpoint.strip_prefix("http://127.0.0.1:") else {
        return Err("update:network");
    };
    let port: u16 = address.parse().map_err(|_| "update:network")?;
    if port == 0 || address != port.to_string() {
        return Err("update:network");
    }
    Ok(Some(endpoint))
}

#[cfg(test)]
mod tests {
    use super::{parse_package, InstallScope, MAX_INSTALLER_BYTES, RESOURCE_ORIGIN};
    use serde_json::{json, Value};

    fn release() -> Value {
        json!({
            "tag_name": "v9.9.0",
            "draft": false,
            "prerelease": false,
            "published_at": "2026-12-08T00:00:00Z",
            "assets": [{
                "name": "toolknit-desktop_9.9.0_x64-setup.exe",
                "state": "uploaded",
                "size": 12345,
                "digest": format!("sha256:{}", "ab".repeat(32)),
                "browser_download_url": "https://download.example/untrusted.exe"
            }]
        })
    }

    #[test]
    fn update_metadata_derives_the_cdn_path_from_the_official_asset_name() {
        let package = parse_package(
            release().to_string().as_bytes(),
            "9.9.0",
            InstallScope::AllUsers,
            RESOURCE_ORIGIN,
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            package.url,
            format!("{RESOURCE_ORIGIN}/release/v9.9.0/toolknit-desktop_9.9.0_x64-setup.exe")
        );
        assert_eq!(package.bytes, 12345);
        assert_eq!(package.sha256, [0xab; 32]);
    }

    #[test]
    fn update_metadata_selects_the_matching_installation_scope() {
        let mut fixture = release();
        assert_eq!(
            parse_package(
                fixture.to_string().as_bytes(),
                "9.9.0",
                InstallScope::CurrentUser,
                RESOURCE_ORIGIN
            ),
            Ok(None)
        );

        fixture["assets"].as_array_mut().unwrap().push(json!({
            "name": "toolknit-desktop_9.9.0_x64-current-user-setup.exe",
            "state": "uploaded",
            "size": 5678,
            "digest": format!("sha256:{}", "cd".repeat(32)),
        }));
        let both = fixture.to_string();
        let current_user = parse_package(
            both.as_bytes(),
            "9.9.0",
            InstallScope::CurrentUser,
            RESOURCE_ORIGIN,
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            current_user.url,
            format!("{RESOURCE_ORIGIN}/release/v9.9.0/toolknit-desktop_9.9.0_x64-current-user-setup.exe")
        );
        assert_eq!(current_user.bytes, 5678);
        assert_eq!(current_user.sha256, [0xcd; 32]);
        let all_users = parse_package(
            both.as_bytes(),
            "9.9.0",
            InstallScope::AllUsers,
            RESOURCE_ORIGIN,
        )
        .unwrap()
        .unwrap();
        assert_eq!(all_users.sha256, [0xab; 32]);

        fixture["assets"].as_array_mut().unwrap().remove(0);
        assert_eq!(
            parse_package(
                fixture.to_string().as_bytes(),
                "9.9.0",
                InstallScope::AllUsers,
                RESOURCE_ORIGIN
            ),
            Ok(None)
        );
    }

    #[test]
    fn update_metadata_skips_unpublished_or_unsupported_assets() {
        for (pointer, value) in [
            ("/draft", json!(true)),
            ("/prerelease", json!(true)),
            ("/published_at", Value::Null),
            (
                "/assets/0/name",
                json!("toolknit-desktop_9.9.0_arm64-setup.exe"),
            ),
            (
                "/assets/0/name",
                json!("../toolknit-desktop_9.9.0_x64-setup.exe"),
            ),
            ("/assets/0/state", json!("starter")),
        ] {
            let mut fixture = release();
            *fixture.pointer_mut(pointer).unwrap() = value;
            assert_eq!(
                parse_package(
                    fixture.to_string().as_bytes(),
                    "9.9.0",
                    InstallScope::AllUsers,
                    RESOURCE_ORIGIN
                ),
                Ok(None)
            );
        }
    }

    #[test]
    fn update_metadata_rejects_mismatched_identity_and_bad_digests() {
        for (pointer, value) in [
            ("/tag_name", json!("v9.9.1")),
            ("/assets/0/digest", Value::Null),
            ("/assets/0/digest", json!("sha256:ab")),
            (
                "/assets/0/digest",
                json!(format!("md5:{}", "ab".repeat(32))),
            ),
            ("/assets/0/size", json!(0)),
            ("/assets/0/size", json!(MAX_INSTALLER_BYTES + 1)),
        ] {
            let mut fixture = release();
            *fixture.pointer_mut(pointer).unwrap() = value;
            assert_eq!(
                parse_package(
                    fixture.to_string().as_bytes(),
                    "9.9.0",
                    InstallScope::AllUsers,
                    RESOURCE_ORIGIN
                ),
                Err("update:integrity")
            );
        }
        let mut fixture = release();
        let copy = fixture["assets"][0].clone();
        fixture["assets"].as_array_mut().unwrap().push(copy);
        assert_eq!(
            parse_package(
                fixture.to_string().as_bytes(),
                "9.9.0",
                InstallScope::AllUsers,
                RESOURCE_ORIGIN
            ),
            Err("update:integrity")
        );
    }
}
