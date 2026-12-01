use serde::Serialize;

/// Error sent to the UI as `{ kind, message }`.
#[derive(Serialize, Debug)]
pub struct AppError {
    pub kind: &'static str,
    pub message: String,
}

impl AppError {
    pub fn new(kind: &'static str, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalid", message)
    }
}

pub type Result<T> = std::result::Result<T, AppError>;
