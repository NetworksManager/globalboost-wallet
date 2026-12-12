//! Amounts in boosts (1 BSTY = 100,000,000 boosts). Parsing is exact decimal,
//! never floating point, so typed amounts never pick up rounding errors.

use serde::{Deserialize, Serialize};
use std::fmt;
use thiserror::Error;

pub const BOOSTS_PER_COIN: i64 = 100_000_000;
/// Upper bound used for sanity checks (GlobalBoost Core's MAX_MONEY).
pub const MAX_MONEY: i64 = 21_000_000 * BOOSTS_PER_COIN;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Amount(pub i64);

#[derive(Debug, Error, PartialEq, Eq)]
pub enum AmountError {
    #[error("enter an amount such as 12.5")]
    Empty,
    #[error("'{0}' is not a number")]
    NotANumber(String),
    #[error("BSTY amounts have at most 8 decimal places")]
    TooPrecise,
    #[error("amount is larger than the total supply")]
    TooLarge,
    #[error("amount cannot be negative")]
    Negative,
}

impl Amount {
    pub const ZERO: Amount = Amount(0);

    pub fn from_boost(boost: i64) -> Self {
        Amount(boost)
    }

    pub fn to_boost(self) -> i64 {
        self.0
    }

    /// Parse a decimal BSTY string ("1", "0.5", "1,234.5"). Commas are thousands separators.
    pub fn parse_coins(s: &str) -> Result<Amount, AmountError> {
        let t: String = s.trim().chars().filter(|c| *c != ',' && *c != '_' && *c != ' ').collect();
        if t.is_empty() {
            return Err(AmountError::Empty);
        }
        if t.starts_with('-') {
            return Err(AmountError::Negative);
        }
        let (whole, frac) = match t.split_once('.') {
            Some((w, f)) => (w, f),
            None => (t.as_str(), ""),
        };
        if (whole.is_empty() && frac.is_empty())
            || !whole.chars().all(|c| c.is_ascii_digit())
            || !frac.chars().all(|c| c.is_ascii_digit())
        {
            return Err(AmountError::NotANumber(s.to_string()));
        }
        if frac.len() > 8 {
            return Err(AmountError::TooPrecise);
        }
        let whole: i64 = if whole.is_empty() { 0 } else { whole.parse().map_err(|_| AmountError::TooLarge)? };
        let frac_padded = format!("{frac:0<8}");
        let frac: i64 = frac_padded.parse().map_err(|_| AmountError::NotANumber(s.to_string()))?;
        let boosts =
            whole.checked_mul(BOOSTS_PER_COIN).and_then(|w| w.checked_add(frac)).ok_or(AmountError::TooLarge)?;
        if boosts > MAX_MONEY {
            return Err(AmountError::TooLarge);
        }
        Ok(Amount(boosts))
    }

    /// Convert a JSON-RPC value (GlobalBoost Core returns amounts as decimal numbers).
    pub fn from_core(v: f64) -> Amount {
        Amount((v * BOOSTS_PER_COIN as f64).round() as i64)
    }

    /// Value to send to GlobalBoost Core as a JSON number with exactly 8 decimals.
    pub fn to_core_string(self) -> String {
        self.format_coins(8, false)
    }

    /// Format as BSTY with `min_decimals` (trailing zeros beyond that are trimmed)
    /// and optional thousands separators.
    pub fn format_coins(self, min_decimals: usize, group: bool) -> String {
        let neg = self.0 < 0;
        let abs = self.0.unsigned_abs();
        let whole = abs / BOOSTS_PER_COIN as u64;
        let frac = abs % BOOSTS_PER_COIN as u64;
        let mut frac_s = format!("{frac:08}");
        while frac_s.len() > min_decimals && frac_s.ends_with('0') {
            frac_s.pop();
        }
        let whole_s = if group { group_thousands(whole) } else { whole.to_string() };
        let sign = if neg { "-" } else { "" };
        if frac_s.is_empty() {
            format!("{sign}{whole_s}")
        } else {
            format!("{sign}{whole_s}.{frac_s}")
        }
    }
}

fn group_thousands(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

impl fmt::Display for Amount {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} BSTY", self.format_coins(2, true))
    }
}

impl std::ops::Add for Amount {
    type Output = Amount;
    fn add(self, o: Amount) -> Amount {
        Amount(self.0 + o.0)
    }
}

impl std::ops::Sub for Amount {
    type Output = Amount;
    fn sub(self, o: Amount) -> Amount {
        Amount(self.0 - o.0)
    }
}

impl std::iter::Sum for Amount {
    fn sum<I: Iterator<Item = Amount>>(iter: I) -> Amount {
        Amount(iter.map(|a| a.0).sum())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_exact_decimals() {
        assert_eq!(Amount::parse_coins("1").unwrap(), Amount(100_000_000));
        assert_eq!(Amount::parse_coins("0.1").unwrap(), Amount(10_000_000));
        assert_eq!(Amount::parse_coins(".00000001").unwrap(), Amount(1));
        assert_eq!(Amount::parse_coins("1,234.5").unwrap(), Amount(123_450_000_000));
        assert_eq!(Amount::parse_coins("0.123456789"), Err(AmountError::TooPrecise));
        assert_eq!(Amount::parse_coins("-1"), Err(AmountError::Negative));
        assert!(Amount::parse_coins("1e5").is_err());
        assert_eq!(Amount::parse_coins("21000001"), Err(AmountError::TooLarge));
    }

    #[test]
    fn formats() {
        assert_eq!(Amount(123_450_000_000).format_coins(2, true), "1,234.50");
        assert_eq!(Amount(1).format_coins(2, false), "0.00000001");
        assert_eq!(Amount(347 * BOOSTS_PER_COIN).to_core_string(), "347.00000000");
        assert_eq!(Amount(-50).format_coins(0, false), "-0.0000005");
        assert_eq!(Amount(5_000_000_000).to_string(), "50.00 BSTY");
    }

    #[test]
    fn core_floats_round_correctly() {
        assert_eq!(Amount::from_core(0.1 + 0.2), Amount(30_000_000));
        assert_eq!(Amount::from_core(20_999_999.976_9), Amount(2_099_999_997_690_000));
    }
}
