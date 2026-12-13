use std::collections::HashMap;
use std::time::Duration;

use axum::http::StatusCode;
use axum::{Extension, Json};
use chrono::Utc;
use livekit_api::access_token::{AccessToken, VideoGrants};
use serde::Serialize;
use tokio::time::{MissedTickBehavior, interval};
use uuid::Uuid;

use crate::extract::current_user::CurrentUser;
use crate::route::{AppState, Settings};

/// Drop people who stopped polling (app closed, connection lost, ...).
const QUEUE_STALE_SECS: i64 = 90;
/// Drop matches that were never used so they don't leak forever.
const MATCH_STALE_SECS: i64 = 900;
/// How long the LiveKit room token is valid for.
const TOKEN_TTL_SECS: u64 = 600;

#[derive(Clone)]
pub struct QueueEntry {
    pub email: String,
    pub joined_at: i64,
}

#[derive(Clone)]
pub struct ActiveMatch {
    pub room: String,
    pub peer_email: String,
    pub peer_name: String,
    pub created_at: i64,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum QueueResponse {
    Idle,
    Waiting {
        position: usize,
    },
    Matched {
        room: String,
        url: String,
        token: String,
        partner: String,
    },
}

pub async fn join_queue(
    Extension(state): Extension<AppState>,
    CurrentUser { email }: CurrentUser,
) -> Result<Json<QueueResponse>, (StatusCode, String)> {
    let now = Utc::now().timestamp();

    if let Some(response) = existing_match(&state, &email, now).await? {
        return Ok(Json(response));
    }

    {
        let mut queue = state.queue.lock().await;
        prune_queue(&mut queue, now);
        if let Some(entry) = queue.iter_mut().find(|entry| entry.email == email) {
            entry.joined_at = now;
        } else {
            queue.push(QueueEntry {
                email: email.clone(),
                joined_at: now,
            });
        }
    }

    try_match(&state, &email, now).await?;

    if let Some(response) = existing_match(&state, &email, now).await? {
        return Ok(Json(response));
    }

    let queue = state.queue.lock().await;
    let position = queue
        .iter()
        .position(|entry| entry.email == email)
        .map(|index| index + 1)
        .unwrap_or(1);
    Ok(Json(QueueResponse::Waiting { position }))
}

pub async fn queue_status(
    Extension(state): Extension<AppState>,
    CurrentUser { email }: CurrentUser,
) -> Result<Json<QueueResponse>, (StatusCode, String)> {
    let now = Utc::now().timestamp();

    // Polling also acts as a heartbeat so the queue doesn't drop us.
    {
        let mut queue = state.queue.lock().await;
        prune_queue(&mut queue, now);
        if let Some(entry) = queue.iter_mut().find(|entry| entry.email == email) {
            entry.joined_at = now;
        }
    }

    if let Some(response) = existing_match(&state, &email, now).await? {
        return Ok(Json(response));
    }

    let queue = state.queue.lock().await;
    if let Some(index) = queue.iter().position(|entry| entry.email == email) {
        return Ok(Json(QueueResponse::Waiting {
            position: index + 1,
        }));
    }

    Ok(Json(QueueResponse::Idle))
}

pub async fn leave_queue(
    Extension(state): Extension<AppState>,
    CurrentUser { email }: CurrentUser,
) -> StatusCode {
    {
        let mut queue = state.queue.lock().await;
        queue.retain(|entry| entry.email != email);
    }

    // If we were in a call, free the partner too so they don't stay stuck
    // pointed at a room the other person has left.
    let mut matches = state.matches.lock().await;
    if let Some(active) = matches.remove(&email) {
        matches.remove(&active.peer_email);
    }

    StatusCode::NO_CONTENT
}

/// Pairs the current user with one random other waiting user, if one exists.
async fn try_match(state: &AppState, email: &str, now: i64) -> Result<(), (StatusCode, String)> {
    let mut queue = state.queue.lock().await;
    prune_queue(&mut queue, now);

    let Some(pos) = queue.iter().position(|entry| entry.email == email) else {
        return Ok(());
    };
    if queue.len() < 2 {
        return Ok(());
    }

    // Pick a random entry that isn't us. UUID v4 is our cheap RNG.
    let mut partner_pos = (Uuid::new_v4().as_u128() as usize) % (queue.len() - 1);
    if partner_pos >= pos {
        partner_pos += 1;
    }

    let me = queue[pos].clone();
    let partner = queue[partner_pos].clone();

    let (first, second) = if pos > partner_pos {
        (pos, partner_pos)
    } else {
        (partner_pos, pos)
    };
    queue.remove(first);
    queue.remove(second);
    drop(queue);

    let (my_name, partner_name) = {
        let settings = state.settings.lock().await;
        (
            display_name_from(&settings, &me.email),
            display_name_from(&settings, &partner.email),
        )
    };

    let room = format!("call-{}", Uuid::new_v4());

    let mut matches = state.matches.lock().await;
    matches.insert(
        me.email.clone(),
        ActiveMatch {
            room: room.clone(),
            peer_email: partner.email.clone(),
            peer_name: partner_name,
            created_at: now,
        },
    );
    matches.insert(
        partner.email.clone(),
        ActiveMatch {
            room,
            peer_email: me.email,
            peer_name: my_name,
            created_at: now,
        },
    );

    Ok(())
}

async fn existing_match(
    state: &AppState,
    email: &str,
    now: i64,
) -> Result<Option<QueueResponse>, (StatusCode, String)> {
    let active = {
        let mut matches = state.matches.lock().await;
        prune_matches(&mut matches, now);
        matches.get(email).cloned()
    };

    let Some(active) = active else {
        return Ok(None);
    };

    match build_matched(state, email, &active).await {
        Ok(response) => Ok(Some(response)),
        Err(error) => {
            state.matches.lock().await.remove(email);
            Err(error)
        }
    }
}

async fn build_matched(
    state: &AppState,
    email: &str,
    active: &ActiveMatch,
) -> Result<QueueResponse, (StatusCode, String)> {
    let url = env("LIVEKIT_URL")?;
    let api_key = env("LIVEKIT_API_KEY")?;
    let api_secret = env("LIVEKIT_API_SECRET")?;

    let name = {
        let settings = state.settings.lock().await;
        display_name_from(&settings, email)
    };

    let token = AccessToken::with_api_key(&api_key, &api_secret)
        .with_identity(email)
        .with_name(name.as_str())
        .with_ttl(Duration::from_secs(TOKEN_TTL_SECS))
        .with_grants(VideoGrants {
            room_join: true,
            room: active.room.clone(),
            ..Default::default()
        })
        .to_jwt()
        .map_err(|error| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Could not create a call token: {error}"),
            )
        })?;

    Ok(QueueResponse::Matched {
        room: active.room.clone(),
        url,
        token,
        partner: active.peer_name.clone(),
    })
}

fn env(key: &str) -> Result<String, (StatusCode, String)> {
    std::env::var(key).map_err(|_| {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            format!("Calls are not configured: {key} is missing on the server."),
        )
    })
}

fn display_name_from(settings: &HashMap<String, Settings>, email: &str) -> String {
    settings
        .get(email)
        .and_then(|setting| setting.display_name.clone())
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| {
            email
                .split('@')
                .next()
                .filter(|name| !name.is_empty())
                .unwrap_or("Someone")
                .to_string()
        })
}

fn prune_queue(queue: &mut Vec<QueueEntry>, now: i64) {
    queue.retain(|entry| now - entry.joined_at <= QUEUE_STALE_SECS);
}

fn prune_matches(matches: &mut HashMap<String, ActiveMatch>, now: i64) {
    matches.retain(|_, active| now - active.created_at <= MATCH_STALE_SECS);
}

pub async fn cleanup(state: AppState) {
    let mut ticker = interval(Duration::from_secs(30));
    ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);

    loop {
        ticker.tick().await;
        let now = Utc::now().timestamp();

        {
            let mut queue = state.queue.lock().await;
            prune_queue(&mut queue, now);
        }
        {
            let mut matches = state.matches.lock().await;
            prune_matches(&mut matches, now);
        }
    }
}
