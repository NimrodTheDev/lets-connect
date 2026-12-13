mod auth;
mod health;
pub mod live;
pub mod queue;
mod user;

use crate::route::live::{check_last_seen, live_pool};
use crate::route::queue::{ActiveMatch, QueueEntry};
use crate::store::{self, PersistedState};
use axum::http::Method;
use axum::routing::{get, post};
use axum::{Extension, Router};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Arc;
use tokio::sync::Mutex;
use tower_http::cors::{Any, CorsLayer};
use uuid::Uuid;

#[derive(Default, Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct Settings {
    pub display_name: Option<String>,
    pub email: String,
    pub avatar_url: Option<String>,
    pub interests: Option<Vec<String>>,
    pub onboarded: bool,
    pub radius_km: usize,
    pub tags: Option<Vec<String>>,
    pub live_until: Option<usize>,
    pub one_liner: Option<String>,
    pub approximate_location: bool,
    pub status: Option<String>,
    pub can_ask_again: bool,
    pub is_live: bool,
    pub onboarding_completed: bool,
    pub onboarding_next_step: Option<String>,
    pub last_seen_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Location {
    pub latitude: f64,
    pub longitude: f64,
    pub accuracy: Option<f64>,
    pub timestamp: i64,
}

#[derive(Clone, Default)]
pub struct AppState {
    pub users: Arc<Mutex<Vec<(String, String)>>>,
    // email -> hashed session token (one session per user)
    pub sessions: Arc<Mutex<HashMap<String, String>>>,
    pub settings: Arc<Mutex<HashMap<String, Settings>>>,
    pub locations: Arc<Mutex<HashMap<String, Location>>>,
    // Random 1:1 call matchmaking.
    pub queue: Arc<Mutex<Vec<QueueEntry>>>,
    pub matches: Arc<Mutex<HashMap<String, ActiveMatch>>>,
    // Serializes snapshot writes so two saves can't interleave.
    pub write_lock: Arc<Mutex<()>>,
}
impl AppState {
    /// Saves the durable parts of the app (accounts and profiles) to disk.
    pub async fn persist(&self) {
        let users = self.users.lock().await.clone();
        let settings = self.settings.lock().await.clone();
        let snapshot = PersistedState { users, settings };

        let _guard = self.write_lock.lock().await;
        if let Err(error) = store::write(&snapshot).await {
            eprintln!("could not persist state: {error}");
        }
    }
}
// Hashes a session token before it's stored or looked up.
// DefaultHasher is fine for learning; switch to SHA-256 with the database.
pub fn hash_session(token: &Uuid) -> String {
    let mut hasher = DefaultHasher::new();
    token.hash(&mut hasher);
    hasher.finish().to_string()
}

pub async fn create_route() -> Router<()> {
    let cors = CorsLayer::new()
        .allow_methods([Method::GET, Method::POST])
        .allow_origin(Any);
    let persisted = store::load().await;
    let state = AppState {
        users: Arc::new(Mutex::new(persisted.users)),
        settings: Arc::new(Mutex::new(persisted.settings)),
        ..AppState::default()
    };
    tokio::spawn(check_last_seen(state.clone()));
    tokio::spawn(queue::cleanup(state.clone()));

    let protected: Router<()> = Router::new()
        .route("/me", get(user::me))
        .route("/logout", post(user::logout))
        .route("/settings", get(user::settings).post(user::edit_settings))
        .route(
            "/location",
            post(user::post_location).get(user::get_location_nearby),
        )
        .route("/live", post(live_pool))
        .route("/queue/join", post(queue::join_queue))
        .route("/queue/status", get(queue::queue_status))
        .route("/queue/leave", post(queue::leave_queue));

    Router::new()
        .merge(protected)
        .route("/health", get(health::health))
        .route("/signup", post(auth::sign_up))
        .route("/login", post(auth::login))
        .layer(cors)
        .layer(Extension(state))
}
