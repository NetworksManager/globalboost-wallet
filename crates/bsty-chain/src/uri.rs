//! `globalboost:` payment URIs (BIP-21 style), as produced by GlobalBoost Core's
//! receive dialog. SegWit addresses are upper-cased to make QR codes smaller.

use crate::address::{Address, AddressError};
use crate::amount::{Amount, AmountError};
use crate::params::Network;
use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PaymentUri {
    pub address: String,
    pub amount: Option<Amount>,
    pub label: Option<String>,
    pub message: Option<String>,
    /// PayJoin (BIP78) endpoint of the receiver (`pj=`): an https or .onion URL.
    pub pj: Option<String>,
    /// `pjos=0`: the receiver does not allow its payment output to be changed. The wallet
    /// never accepts a changed payment output anyway.
    pub pj_output_substitution: Option<bool>,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum UriError {
    #[error("payment links start with 'globalboost:'")]
    Scheme,
    #[error(transparent)]
    Address(#[from] AddressError),
    #[error(transparent)]
    Amount(#[from] AmountError),
    #[error("this payment link has a required parameter the wallet does not understand: {0}")]
    UnknownRequired(String),
}

impl PaymentUri {
    pub fn parse(s: &str, network: Network) -> Result<PaymentUri, UriError> {
        let s = s.trim();
        let scheme = network.params().uri_scheme;
        let rest = match s.split_once(':') {
            Some((sch, rest)) if sch.eq_ignore_ascii_case(scheme) => rest,
            _ => return Err(UriError::Scheme),
        };
        let (addr, query) = rest.split_once('?').unwrap_or((rest, ""));
        let parsed = Address::parse(addr, network)?;
        let mut uri = PaymentUri { address: parsed.encode(), ..Default::default() };
        for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
            match k.as_ref() {
                "amount" => uri.amount = Some(Amount::parse_coins(&v)?),
                "label" => uri.label = Some(v.into_owned()),
                "message" => uri.message = Some(v.into_owned()),
                "pj" => uri.pj = Some(v.into_owned()),
                "pjos" => uri.pj_output_substitution = Some(v != "0"),
                other if other.starts_with("req-") => return Err(UriError::UnknownRequired(other.to_string())),
                _ => {}
            }
        }
        Ok(uri)
    }

    pub fn to_uri(&self, network: Network) -> String {
        let scheme = network.params().uri_scheme;
        let is_bech = self.address.to_ascii_lowercase().starts_with(network.params().bech32_hrp);
        let addr = if is_bech { self.address.to_ascii_uppercase() } else { self.address.clone() };
        let mut q = url::form_urlencoded::Serializer::new(String::new());
        if let Some(a) = self.amount {
            q.append_pair("amount", &a.format_coins(0, false));
        }
        if let Some(l) = &self.label {
            q.append_pair("label", l);
        }
        if let Some(m) = &self.message {
            q.append_pair("message", m);
        }
        if let Some(pj) = &self.pj {
            q.append_pair("pj", pj);
            if self.pj_output_substitution == Some(false) {
                q.append_pair("pjos", "0");
            }
        }
        let q = q.finish();
        if q.is_empty() {
            format!("{scheme}:{addr}")
        } else {
            format!("{scheme}:{addr}?{q}")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        let u = PaymentUri {
            address: "gb1qw508d6qejxtdg4y5r3zarvary0c5xw7k2j3wsu".into(),
            amount: Some(Amount(150_000_000)),
            label: Some("Coffee & cake".into()),
            message: None,
            pj: None,
            pj_output_substitution: None,
        };
        let s = u.to_uri(Network::Mainnet);
        assert!(s.starts_with("globalboost:GB1Q"));
        assert!(s.contains("amount=1.5"));
        let back = PaymentUri::parse(&s, Network::Mainnet).unwrap();
        assert_eq!(back, u);
    }

    #[test]
    fn payjoin_endpoint() {
        let s =
            "globalboost:YEttXw73ax47DKexuaa5CB4vSoPWYAcHZB?amount=2&pj=https%3A%2F%2Fpay.example%2Fpj%3Fid%3D7&pjos=0";
        let u = PaymentUri::parse(s, Network::Mainnet).unwrap();
        assert_eq!(u.pj.as_deref(), Some("https://pay.example/pj?id=7"));
        assert_eq!(u.pj_output_substitution, Some(false));
        let back = PaymentUri::parse(&u.to_uri(Network::Mainnet), Network::Mainnet).unwrap();
        assert_eq!(back, u);
        let u = PaymentUri::parse(
            "globalboost:YEttXw73ax47DKexuaa5CB4vSoPWYAcHZB?pj=http://abc.onion/pj",
            Network::Mainnet,
        )
        .unwrap();
        assert_eq!((u.pj.as_deref(), u.pj_output_substitution), (Some("http://abc.onion/pj"), None));
    }

    #[test]
    fn rejects_unknown_required() {
        let e = PaymentUri::parse("globalboost:YEttXw73ax47DKexuaa5CB4vSoPWYAcHZB?req-foo=1", Network::Mainnet);
        assert!(matches!(e, Err(UriError::UnknownRequired(_))));
        assert_eq!(PaymentUri::parse("bitcoin:abc", Network::Mainnet), Err(UriError::Scheme));
    }
}
