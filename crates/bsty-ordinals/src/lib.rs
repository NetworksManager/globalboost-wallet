//! GlobalBoost Ordinals support.
//!
//! * [`client::OrdpoolClient`] reads the REST API of Ordpool GlobalBoost
//!   (GlobalBoost/ordpool-globalboost): inscriptions, owners, boost points, history,
//!   the live mempool and recommended fees. It works against the public instance
//!   (`https://ordpool.globalboost.ai`) or a self-hosted one, optionally over Tor.
//! * [`satflow`] applies ord's first-in-first-out rule to a transaction so the
//!   wallet can show, before signing, where every inscription in its inputs ends up.
//! * [`transfer`] plans a transaction that sends one inscription to a recipient
//!   with explicit input and output order, so the inscription cannot be lost to fees.
//! * [`envelope`] builds and parses ord's `OP_FALSE OP_IF "ord" ... OP_ENDIF` envelope.
//! * [`inscribe`] plans commit/reveal inscribing whose commit is funded and signed by
//!   GlobalBoost Core and whose leftover funds Core can always sweep back.
//! * [`sealed`] encrypts content for chosen recipients (or a passphrase) before it is
//!   inscribed, so only they can read it.
//! * [`flow`] drives GlobalBoost Core through prepare, sign, test and broadcast, and
//!   builds recovery sweeps; the app and the regtest test share it.
//! * [`scan`] finds inscriptions created into the wallet's own outputs from raw
//!   transactions, without asking any server.

pub mod client;
pub mod envelope;
pub mod flow;
pub mod inscribe;
pub mod satflow;
pub mod scan;
pub mod sealed;
pub mod transfer;
pub mod types;

pub use bitcoin;

pub use client::{OrdpoolClient, OrdpoolError};
pub use types::*;
