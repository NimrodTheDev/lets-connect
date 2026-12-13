use crate::extract::data::ApiJson;
use crate::route::{AppState, Settings, hash_session};
use crate::store;
use axum::http::StatusCode;
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use validator::Validate;

#[derive(Deserialize, Debug, Validate)]
pub struct SignUpPayload {
    #[validate(email(message = "email must be a valid email"))]
    pub email: String,
    #[validate(length(min = 8, message = "password must be at least 8 characters"))]
    pub password: String,
}

#[derive(Deserialize, Serialize, Debug, Validate)]
pub struct LoginResponse {
    pub email: String,
    pub success: bool,
    pub session: String,
}
pub async fn sign_up(
    Extension(ext): Extension<AppState>,
    ApiJson(payload): ApiJson<SignUpPayload>,
) -> Result<StatusCode, (StatusCode, String)> {
    let mut users = ext.users.lock().await;
    if users.iter().any(|(email, _)| email == &payload.email) {
        // 409: an account with this email already exists.
        return Err((
            StatusCode::CONFLICT,
            "An account with this email already exists.".to_string(),
        ));
    }

    let password_hash = store::hash_password(&payload.password).map_err(|error| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Could not secure the password: {error}"),
        )
    })?;

    ext.settings.lock().await.insert(
        payload.email.clone(),
        Settings {
            email: payload.email.clone(),
            ..Settings::default()
        },
    );
    users.push((payload.email, password_hash));
    drop(users);

    ext.persist().await;
    Ok(StatusCode::CREATED)
}

pub async fn login(
    Extension(ext): Extension<AppState>,
    ApiJson(payload): ApiJson<SignUpPayload>,
) -> Result<Json<LoginResponse>, StatusCode> {
    let valid = {
        let users = ext.users.lock().await;
        users
            .iter()
            .find(|(email, _)| email == &payload.email)
            .map(|(_, password_hash)| store::verify_password(&payload.password, password_hash))
            .unwrap_or(false)
    };

    if valid {
        let session = Uuid::new_v4();
        ext.sessions
            .lock()
            .await
            .insert(payload.email.clone(), hash_session(&session));
        Ok(Json(LoginResponse {
            email: payload.email.clone(),
            success: true,
            session: session.to_string(),
        }))
    } else {
        // Same response for unknown email and wrong password, so the API
        // doesn't reveal which emails have accounts.
        Err(StatusCode::UNAUTHORIZED)
    }
}
