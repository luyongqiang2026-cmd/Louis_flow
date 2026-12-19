use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use ring::rand::SystemRandom;
use ring::signature::{RsaKeyPair, RSA_PKCS1_SHA256};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::deps_manager::hidden_command;
use crate::error::{AppError, AppResult};
use crate::models::{CloudApiConfig, GcloudStatus};

/**
 * Google Cloud OAuth 2.0 鉴权引擎
 * 支持三种安全方式获取短期 Bearer Token（均只在内存使用，绝不打印或上传密钥）：
 * 1. gcloud ADC：调用本机 gcloud CLI 获取 Application Default Credentials Token
 * 2. Service Account JSON：纯 Rust 使用 ring (RS256) 签署 JWT 换取 OAuth Access Token 并缓存
 * 3. 手动 Bearer Token：直接使用用户粘贴的短期 ya29... Token
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

const DEFAULT_TOKEN_URI: &str = "https://oauth2.googleapis.com/token";
const CLOUD_PLATFORM_SCOPE: &str = "https://www.googleapis.com/auth/cloud-platform";

#[derive(Debug, Deserialize)]
struct ServiceAccountJson {
    client_email: String,
    private_key: String,
    token_uri: Option<String>,
    project_id: Option<String>,
}

struct CachedToken {
    access_token: String,
    expires_at_epoch: u64,
}

fn token_cache() -> &'static Mutex<HashMap<String, CachedToken>> {
    static CACHE: OnceLock<Mutex<HashMap<String, CachedToken>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn now_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Windows 下解析 gcloud 可执行命令名称（兼容 gcloud.cmd）
fn gcloud_program() -> &'static str {
    if cfg!(target_os = "windows") {
        "gcloud.cmd"
    } else {
        "gcloud"
    }
}

/// 执行 gcloud 获取当前可用的 OAuth2 Access Token（优先 ADC，其次普通登录凭证）
pub fn fetch_gcloud_adc_token() -> AppResult<String> {
    let prog = gcloud_program();

    // 优先使用 Application Default Credentials
    if let Ok(output) = hidden_command(prog)
        .args(["auth", "application-default", "print-access-token"])
        .output()
    {
        if output.status.success() {
            let token = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !token.is_empty() {
                return Ok(token);
            }
        }
    }

    // 兜底使用 gcloud auth print-access-token（用户执行过 gcloud auth login 时可用）
    let output = hidden_command(prog)
        .args(["auth", "print-access-token"])
        .output()
        .map_err(|_| {
            AppError::Dependency(
                "未检测到本机 gcloud CLI。请先安装 Google Cloud SDK 并运行 gcloud auth application-default login，或改用 Service Account JSON / Bearer Token。".to_string(),
            )
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Dependency(format!(
            "本机 gcloud 尚未完成登录授权，请运行 `gcloud auth application-default login`。详情：{}",
            stderr.trim()
        )));
    }

    let token = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if token.is_empty() {
        return Err(AppError::Dependency(
            "gcloud 返回了空的 Access Token，请重新登录授权。".to_string(),
        ));
    }
    Ok(token)
}

/// 查询本机 gcloud 默认项目 ID（用于自动填充 GCP Project ID）
pub fn fetch_gcloud_default_project() -> Option<String> {
    let output = hidden_command(gcloud_program())
        .args(["config", "get-value", "project"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let val = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if val.is_empty() || val == "(unset)" {
        None
    } else {
        Some(val)
    }
}

/// 检测本机 gcloud CLI 与 ADC 登录状态（绝不返回明文 Token）
pub fn check_gcloud_status() -> GcloudStatus {
    let ver_ok = hidden_command(gcloud_program())
        .arg("--version")
        .output()
        .is_ok_and(|o| o.status.success());

    if !ver_ok {
        return GcloudStatus {
            cli_available: false,
            adc_token_ready: false,
            default_project: None,
            message: "未检测到 gcloud CLI。可改用「Service Account JSON」或「手动 Bearer Token」完成 OAuth 鉴权。".to_string(),
        };
    }

    let default_project = fetch_gcloud_default_project();
    match fetch_gcloud_adc_token() {
        Ok(_) => GcloudStatus {
            cli_available: true,
            adc_token_ready: true,
            default_project,
            message: "已检测到有效的本机 gcloud OAuth 凭证，可直接调用 Vertex AI / Agent Platform API。".to_string(),
        },
        Err(err) => GcloudStatus {
            cli_available: true,
            adc_token_ready: false,
            default_project,
            message: format!("已安装 gcloud，但尚未取得有效 Token：{err}"),
        },
    }
}

/// 从 PKCS#8 PEM 文本解析 RSA 私钥 DER 字节
fn pem_private_key_to_der(pem: &str) -> AppResult<Vec<u8>> {
    let body: String = pem
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("-----"))
        .collect();
    STANDARD
        .decode(body.as_bytes())
        .map_err(|e| AppError::InvalidInput(format!("Service Account 私钥 PEM 解码失败：{e}")))
}

/// 使用 RS256 签署 Google Service Account OAuth2 JWT 断言
fn build_signed_jwt(sa: &ServiceAccountJson, token_uri: &str) -> AppResult<String> {
    let der = pem_private_key_to_der(&sa.private_key)?;
    let key_pair = RsaKeyPair::from_pkcs8(&der)
        .map_err(|_| AppError::InvalidInput("Service Account 私钥不是有效的 PKCS#8 RSA 格式".to_string()))?;

    let iat = now_epoch_secs();
    let exp = iat + 3600;

    let header = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&json!({
        "alg": "RS256",
        "typ": "JWT"
    }))?);
    let claims = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&json!({
        "iss": sa.client_email,
        "scope": CLOUD_PLATFORM_SCOPE,
        "aud": token_uri,
        "iat": iat,
        "exp": exp
    }))?);

    let signing_input = format!("{header}.{claims}");
    let rng = SystemRandom::new();
    let mut sig = vec![0u8; key_pair.public().modulus_len()];
    key_pair
        .sign(&RSA_PKCS1_SHA256, &rng, signing_input.as_bytes(), &mut sig)
        .map_err(|_| AppError::InvalidInput("签署 Service Account JWT 失败".to_string()))?;

    Ok(format!("{signing_input}.{}", URL_SAFE_NO_PAD.encode(sig)))
}

/// 读取 Service Account JSON 密钥中的 project_id（当界面未填项目 ID 时用于兜底）
pub fn read_service_account_project_id(sa_path: &str) -> Option<String> {
    let trimmed = sa_path.trim();
    if trimmed.is_empty() {
        return None;
    }
    let raw = fs::read_to_string(trimmed).ok()?;
    let sa: ServiceAccountJson = serde_json::from_str(&raw).ok()?;
    sa.project_id.filter(|s| !s.trim().is_empty())
}

/// 通过本机 Service Account JSON 换取短期 OAuth2 Access Token（带内存缓存）
pub async fn fetch_service_account_token(sa_path: &str) -> AppResult<(String, Option<String>)> {
    let trimmed = sa_path.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("尚未指定 Service Account JSON 文件路径".to_string()));
    }
    if !Path::new(trimmed).is_file() {
        return Err(AppError::InvalidInput(format!(
            "Service Account JSON 文件不存在：{trimmed}"
        )));
    }

    let raw = fs::read_to_string(trimmed)?;
    let sa: ServiceAccountJson = serde_json::from_str(&raw)
        .map_err(|e| AppError::InvalidInput(format!("Service Account JSON 格式无效：{e}")))?;
    let project_id = sa.project_id.clone().filter(|s| !s.trim().is_empty());

    // 命中内存缓存且距离过期超过 120 秒时直接复用
    {
        let cache = token_cache().lock().unwrap();
        if let Some(item) = cache.get(trimmed) {
            if item.expires_at_epoch > now_epoch_secs() + 120 {
                return Ok((item.access_token.clone(), project_id));
            }
        }
    }

    let token_uri = sa
        .token_uri
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(DEFAULT_TOKEN_URI);
    let assertion = build_signed_jwt(&sa, token_uri)?;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()?;
    let resp = client
        .post(token_uri)
        .form(&[
            ("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"),
            ("assertion", assertion.as_str()),
        ])
        .send()
        .await?;

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::InvalidInput(format!(
            "Service Account 换取 OAuth Token 失败 (HTTP {status})：{body}"
        )));
    }

    let json: Value = serde_json::from_str(&body)?;
    let access_token = json["access_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::InvalidInput("OAuth 服务器未返回 access_token".to_string()))?
        .to_string();
    let expires_in = json["expires_in"].as_u64().unwrap_or(3600);

    {
        let mut cache = token_cache().lock().unwrap();
        cache.insert(
            trimmed.to_string(),
            CachedToken {
                access_token: access_token.clone(),
                expires_at_epoch: now_epoch_secs() + expires_in,
            },
        );
    }

    Ok((access_token, project_id))
}

/// 统一按配置获取 OAuth2 Bearer Token（以及可选自动推导出的 GCP Project ID）
pub async fn resolve_oauth_bearer_token(cfg: &CloudApiConfig) -> AppResult<(String, Option<String>)> {
    match cfg.auth_mode.as_str() {
        "gcloud-adc" => {
            let (token, proj) = tokio::task::spawn_blocking(|| -> AppResult<_> {
                let t = fetch_gcloud_adc_token()?;
                let p = fetch_gcloud_default_project();
                Ok((t, p))
            })
            .await
            .map_err(|e| AppError::Dependency(format!("调用 gcloud 线程异常：{e}")))??;
            Ok((token, proj))
        }
        "service-account" => fetch_service_account_token(&cfg.service_account_path).await,
        "bearer-token" => {
            let tok = cfg
                .bearer_token
                .trim()
                .strip_prefix("Bearer ")
                .unwrap_or(cfg.bearer_token.trim())
                .to_string();
            if tok.is_empty() {
                return Err(AppError::Dependency("尚未粘贴 OAuth2 Bearer Token".to_string()));
            }
            Ok((tok, None))
        }
        other => Err(AppError::InvalidInput(format!("不支持的 OAuth 鉴权方式：{other}"))),
    }
}

/// 快速判断云端配置是否具备完整鉴权凭据
pub fn has_cloud_credentials(cfg: &CloudApiConfig) -> bool {
    match cfg.auth_mode.as_str() {
        "gcloud-adc" => true,
        "service-account" => !cfg.service_account_path.trim().is_empty(),
        "bearer-token" => !cfg.bearer_token.trim().is_empty(),
        _ => !cfg.api_key.trim().is_empty(),
    }
}
