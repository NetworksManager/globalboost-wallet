//! GlobalBoost (BSTY) chain parameters, address encoding and amounts.
//!
//! Every value here is taken from GlobalBoost-Y 25.x (`src/kernel/chainparams.cpp`
//! and `src/chainparamsbase.cpp`). Keep this crate free of I/O so it can be used
//! by the wallet backend, tools and tests alike.

pub mod address;
pub mod amount;
pub mod params;
pub mod silent;
pub mod uri;
pub mod xpub;

pub use address::{Address, AddressError, AddressKind};
pub use amount::{Amount, AmountError};
pub use params::{ChainParams, Network};
pub use uri::{PaymentUri, UriError};
