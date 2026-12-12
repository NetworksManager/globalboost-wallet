import { describe, expect, it } from 'vitest';
import { chunk, formatAmount, formatHashrate, parseAmount } from './format';

describe('amounts', () => {
  it('formats BSTY with grouping and trimmed decimals', () => {
    expect(formatAmount(123_450_000_000)).toBe('1,234.50 BSTY');
    expect(formatAmount(1)).toBe('0.00000001 BSTY');
    expect(formatAmount(-250 * 1e8)).toBe('−250.00 BSTY');
    expect(formatAmount(5000, 'boosts')).toBe('5,000 boosts');
  });

  it('parses exactly without floating point drift', () => {
    expect(parseAmount('0.1')).toEqual({ boosts: 10_000_000 });
    expect(parseAmount('1,234.56789012')).toEqual({ boosts: 123_456_789_012 });
    expect(parseAmount('.00000001')).toEqual({ boosts: 1 });
    expect(parseAmount('0.123456789')).toHaveProperty('error');
    expect(parseAmount('abc')).toHaveProperty('error');
    expect(parseAmount('546', 'boosts')).toEqual({ boosts: 546 });
  });
});

describe('display helpers', () => {
  it('chunks addresses in fours', () => {
    expect(chunk('gb1qw508d6qe')).toEqual(['gb1q', 'w508', 'd6qe']);
  });
  it('formats hashrates', () => {
    expect(formatHashrate(2100)).toBe('2.10 kH/s');
    expect(formatHashrate(0)).toBe('0 H/s');
  });
});

describe('formatBytes', () => {
  it('uses the largest sensible unit', async () => {
    const { formatBytes } = await import('./format');
    expect(formatBytes(512)).toBe('512 bytes');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatBytes(1_284_000_000)).toBe('1.2 GB');
    expect(formatBytes(null)).toBe('unknown size');
  });
});
