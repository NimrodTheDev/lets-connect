mod extract;
mod route;
mod store;

use tokio::net::TcpListener;

#[tokio::main]
async fn main() {
    dotenvy::dotenv().ok();

    let port = std::env::var("PORT").unwrap_or_else(|_| "1000".to_string());
    let listener = TcpListener::bind(format!("0.0.0.0:{port}"))
        .await
        .expect("bind failed");
    axum::serve(listener, route::create_route().await)
        .await
        .expect("launch failed");
}
