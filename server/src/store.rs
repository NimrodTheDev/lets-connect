use std::collections::HashMap;
use std::path::PathBuf;

use argon2::password_hash::SaltString;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::route::Settings;

/// Everything that survives a server restart. Sessions are intentionally not
/// persisted, so a restart signs everybody out.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct PersistedState {
    /// (email, argon2 password hash)
    pub users: Vec<(String, String)>,
    pub settings: HashMap<String, Settings>,
}

pub fn data_path() -> PathBuf {
    std::env::var("DATA_FILE")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("data/state.json"))
}

pub async fn load() -> PersistedState {
    let path = data_path();
    match tokio::fs::read(&path).await {
        Ok(bytes) => match serde_json::from_slice(&bytes) {
            Ok(state) => state,
            Err(error) => {
                eprintln!("could not parse {}: {error}", path.display());
                PersistedState::default()
            }
        },
        Err(_) => PersistedState::default(),
    }
}

/// Writes the whole snapshot to a temp file, then renames it into place so a
/// crash can never leave a half-written state file behind.
pub async fn write(state: &PersistedState) -> std::io::Result<()> {
    let path = data_path();
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            tokio::fs::create_dir_all(parent).await?;
        }
    }

    let tmp = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(state).map_err(std::io::Error::other)?;
    tokio::fs::write(&tmp, bytes).await?;
    tokio::fs::rename(&tmp, &path).await?;
    Ok(())
}

pub fn hash_password(password: &str) -> Result<String, String> {
    // UUID v4 gives us a random 16-byte salt without pulling in another RNG.
    let salt = SaltString::encode_b64(Uuid::new_v4().as_bytes()).map_err(|e| e.to_string())?;
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(|e| e.to_string())
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}
