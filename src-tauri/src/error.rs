use serde::Serialize;

/// Error sent to the UI. `message` is plain language; `detail` is for the log
/// panel and bug reports. Never contains secrets.
#[derive(Debug, Clone, Serialize)]
pub struct AppError {
    pub code: String,
    pub message: String,
    pub detail: Option<String>,
}

impl AppError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        AppError { code: code.into(), message: message.into(), detail: None }
    }

    pub fn not_connected() -> Self {
        AppError::new("not_connected", "Connect to a GlobalBoost node first (Settings > Connection).")
    }

    pub fn no_wallet() -> Self {
        AppError::new("no_wallet", "Open or create a wallet first.")
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<bsty_rpc::RpcError> for AppError {
    fn from(e: bsty_rpc::RpcError) -> Self {
        let code = match &e {
            bsty_rpc::RpcError::Rpc { code, .. } => format!("rpc_{code}"),
            bsty_rpc::RpcError::Unauthorized => "unauthorized".into(),
            bsty_rpc::RpcError::Transport { .. } => "unreachable".into(),
            bsty_rpc::RpcError::CookieMissing { .. } => "cookie_missing".into(),
            _ => "node_error".into(),
        };
        AppError { code, message: e.user_message(), detail: Some(e.to_string()) }
    }
}

impl From<bsty_ordinals::OrdpoolError> for AppError {
    fn from(e: bsty_ordinals::OrdpoolError) -> Self {
        AppError { code: "ordinals".into(), message: e.to_string(), detail: None }
    }
}

impl From<bsty_ordinals::flow::FlowError> for AppError {
    fn from(e: bsty_ordinals::flow::FlowError) -> Self {
        match e {
            // Keep node errors (e.g. -13 wallet locked) so the UI can ask to unlock.
            bsty_ordinals::flow::FlowError::Rpc(r) => r.into(),
            bsty_ordinals::flow::FlowError::Inscribe(i) => AppError::new("inscribe", i.to_string()),
            bsty_ordinals::flow::FlowError::Refused(m) => AppError::new("inscribe", m),
        }
    }
}

impl From<bsty_ordinals::transfer::TransferError> for AppError {
    fn from(e: bsty_ordinals::transfer::TransferError) -> Self {
        AppError::new("inscription_transfer", e.to_string())
    }
}

impl From<bsty_ai::AiError> for AppError {
    fn from(e: bsty_ai::AiError) -> Self {
        AppError::new("ai", e.to_string())
    }
}

impl From<bsty_node::NodeError> for AppError {
    fn from(e: bsty_node::NodeError) -> Self {
        let code = match e {
            bsty_node::NodeError::NotIncluded => "no_node_binary",
            bsty_node::NodeError::Timeout => "node_timeout",
            _ => "node_failed",
        };
        AppError::new(code, e.to_string())
    }
}

impl From<bsty_miner::MinerError> for AppError {
    fn from(e: bsty_miner::MinerError) -> Self {
        AppError::new("miner", e.to_string())
    }
}

impl From<bsty_chain::AddressError> for AppError {
    fn from(e: bsty_chain::AddressError) -> Self {
        AppError::new("address", e.to_string())
    }
}

impl From<bsty_chain::AmountError> for AppError {
    fn from(e: bsty_chain::AmountError) -> Self {
        AppError::new("amount", e.to_string())
    }
}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        AppError {
            code: "io".into(),
            message: "A file could not be read or written.".into(),
            detail: Some(e.to_string()),
        }
    }
}

pub type AppResult<T> = Result<T, AppError>;
