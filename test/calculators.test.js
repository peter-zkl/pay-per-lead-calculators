'use strict';

// Run with:  node --test test/calculators.test.js
// (Node 18+; no dependencies.)

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  calculateLeadEconomics,
  buildSensitivityTable,
  invalidCreditCap,
  calculateInvalidLeadCap,
  normalizeUtmValue,
  UTM_PRESETS,
  buildUtmUrl,
  buildUtmBatch,
  utmBatchToCsv,
} = require('../src/calculators.js');

// Example inputs used across the economics tests (illustrative only):
// job $10,000, 40% margin -> $4,000 gross profit per job;
// 50% contacted, 20% of contacted close -> 0.10 expected jobs per lead;
// ceiling = $4,000 * 0.10 = $400 per lead.
const EXAMPLE = {
  averageJobValue: 10000,
  grossMarginPercent: 40,
  contactRatePercent: 50,
  closeRatePercent: 20,
  pricePerLead: 75,
};

test('lead economics: example calculation', () => {
  const r = calculateLeadEconomics({ ...EXAMPLE, leadCount: 20 });
  assert.equal(r.grossProfitPerJob, 4000);
  assert.equal(r.expectedClosedJobsPerLead, 0.1);
  assert.equal(r.expectedClosedJobs, 2);
  assert.equal(r.maxPayablePricePerLead, 400);
  assert.equal(r.totalLeadCost, 1500);
  assert.equal(r.costPerClosedJob, 750);
  assert.equal(r.breakEvenCloseRatePercent, 3.75);
  assert.equal(r.breakEvenPossible, true);
  assert.equal(r.expectedGrossProfit, 8000);
  assert.equal(r.expectedGrossProfitAfterLeadCost, 6500);
  assert.equal(r.priceIsAtOrBelowCeiling, true);
});

test('lead economics: price above the ceiling is flagged', () => {
  const r = calculateLeadEconomics({ ...EXAMPLE, pricePerLead: 450 });
  assert.equal(r.maxPayablePricePerLead, 400);
  assert.equal(r.priceIsAtOrBelowCeiling, false);
  assert.ok(r.expectedGrossProfitAfterLeadCost < 0);
});

test('lead economics: decimals are accepted and money is rounded to cents', () => {
  const r = calculateLeadEconomics({
    averageJobValue: 12345.67,
    grossMarginPercent: 33.3,
    contactRatePercent: 62.5,
    closeRatePercent: 12.5,
    pricePerLead: 74.99,
    leadCount: 7,
  });
  // 12345.67 * 0.333 = 4111.10811 -> 4111.11
  assert.equal(r.grossProfitPerJob, 4111.11);
  // 4111.10811 * 0.625 * 0.125 = 321.180... -> 321.18
  assert.equal(r.maxPayablePricePerLead, 321.18);
  assert.equal(r.totalLeadCost, 524.93);
});

test('lead economics: zero contact or close rate -> ceiling 0, cost per job null', () => {
  const noContact = calculateLeadEconomics({ ...EXAMPLE, contactRatePercent: 0 });
  assert.equal(noContact.maxPayablePricePerLead, 0);
  assert.equal(noContact.costPerClosedJob, null);
  assert.equal(noContact.breakEvenCloseRatePercent, null);
  assert.equal(noContact.breakEvenPossible, false);

  const noClose = calculateLeadEconomics({ ...EXAMPLE, closeRatePercent: 0 });
  assert.equal(noClose.maxPayablePricePerLead, 0);
  assert.equal(noClose.costPerClosedJob, null);
  // Break-even close rate is still computable when contact rate > 0.
  assert.equal(noClose.breakEvenCloseRatePercent, 3.75);
});

test('lead economics: zero margin and zero price edges', () => {
  const noMargin = calculateLeadEconomics({ ...EXAMPLE, grossMarginPercent: 0 });
  assert.equal(noMargin.grossProfitPerJob, 0);
  assert.equal(noMargin.maxPayablePricePerLead, 0);
  assert.equal(noMargin.breakEvenCloseRatePercent, null);

  const free = calculateLeadEconomics({ ...EXAMPLE, pricePerLead: 0 });
  assert.equal(free.breakEvenCloseRatePercent, 0);
  assert.equal(free.costPerClosedJob, 0);
  assert.equal(free.priceIsAtOrBelowCeiling, true);
});

test('lead economics: break-even over 100% is reported as impossible', () => {
  // Ceiling at 100% close rate would be $4,000 * 0.5 = $2,000 < $3,000 price.
  const r = calculateLeadEconomics({ ...EXAMPLE, pricePerLead: 3000 });
  assert.equal(r.breakEvenCloseRatePercent, 150);
  assert.equal(r.breakEvenPossible, false);
});

test('lead economics: rejects empty, missing, and non-numeric input', () => {
  assert.throws(() => calculateLeadEconomics({ ...EXAMPLE, averageJobValue: '' }), TypeError);
  assert.throws(() => calculateLeadEconomics({ ...EXAMPLE, averageJobValue: null }), TypeError);
  assert.throws(() => calculateLeadEconomics({ ...EXAMPLE, grossMarginPercent: undefined }), TypeError);
  assert.throws(() => calculateLeadEconomics({ ...EXAMPLE, contactRatePercent: 'abc' }), TypeError);
  assert.throws(() => calculateLeadEconomics({ ...EXAMPLE, closeRatePercent: NaN }), TypeError);
  assert.throws(() => calculateLeadEconomics({ ...EXAMPLE, pricePerLead: Infinity }), TypeError);
  assert.throws(() => calculateLeadEconomics(), TypeError);
});

test('lead economics: rejects zero/negative job value, negative price, >100% rates', () => {
  assert.throws(() => calculateLeadEconomics({ ...EXAMPLE, averageJobValue: 0 }), RangeError);
  assert.throws(() => calculateLeadEconomics({ ...EXAMPLE, averageJobValue: -5000 }), RangeError);
  assert.throws(() => calculateLeadEconomics({ ...EXAMPLE, pricePerLead: -1 }), RangeError);
  assert.throws(() => calculateLeadEconomics({ ...EXAMPLE, grossMarginPercent: 100.01 }), RangeError);
  assert.throws(() => calculateLeadEconomics({ ...EXAMPLE, contactRatePercent: 101 }), RangeError);
  assert.throws(() => calculateLeadEconomics({ ...EXAMPLE, closeRatePercent: -5 }), RangeError);
});

test('lead economics: 100% rates are allowed; leadCount must be a positive whole number', () => {
  const r = calculateLeadEconomics({
    ...EXAMPLE, contactRatePercent: 100, closeRatePercent: 100, leadCount: 3,
  });
  assert.equal(r.expectedClosedJobs, 3);
  assert.equal(r.maxPayablePricePerLead, 4000);

  assert.throws(() => calculateLeadEconomics({ ...EXAMPLE, leadCount: 0 }), RangeError);
  assert.throws(() => calculateLeadEconomics({ ...EXAMPLE, leadCount: 2.5 }), RangeError);
  assert.throws(() => calculateLeadEconomics({ ...EXAMPLE, leadCount: -3 }), RangeError);
});

test('sensitivity table: ceiling moves with close rate, duplicates removed', () => {
  const rows = buildSensitivityTable(EXAMPLE, [10, 20, 30, 20]);
  assert.deepEqual(rows.map((r) => r.closeRatePercent), [10, 20, 30]);
  assert.deepEqual(rows.map((r) => r.maxPayablePricePerLead), [200, 400, 600]);
  assert.deepEqual(rows.map((r) => r.costPerClosedJob), [1500, 750, 500]);
});

test('sensitivity table: rejects empty list and out-of-range rates', () => {
  assert.throws(() => buildSensitivityTable(EXAMPLE, []), TypeError);
  assert.throws(() => buildSensitivityTable(EXAMPLE, '20'), TypeError);
  assert.throws(() => buildSensitivityTable(EXAMPLE, [20, 120]), RangeError);
  assert.throws(() => buildSensitivityTable(EXAMPLE, ['']), TypeError);
});

test('invalid cap: ceil(20%) rounding', () => {
  assert.equal(invalidCreditCap(0), 0);
  assert.equal(invalidCreditCap(1), 1);   // ceil(0.2)
  assert.equal(invalidCreditCap(5), 1);   // exactly 1
  assert.equal(invalidCreditCap(6), 2);   // ceil(1.2)
  assert.equal(invalidCreditCap(23), 5);  // ceil(4.6)
  assert.equal(invalidCreditCap(100), 20);
});

test('invalid cap: billing impact with over-cap claims', () => {
  const r = calculateInvalidLeadCap({
    countedSubmissions: 23, invalidClaims: 7, pricePerLead: 75,
  });
  assert.equal(r.creditCap, 5);
  assert.equal(r.creditableClaims, 5);
  assert.equal(r.overCapClaims, 2);
  assert.equal(r.overCapRequiresRedactedEvidenceAndWrittenConfirmation, true);
  assert.equal(r.billableLeads, 18);
  assert.equal(r.grossAmount, 1725);
  assert.equal(r.creditAmount, 375);
  assert.equal(r.amountDue, 1350);
});

test('invalid cap: claims within cap, TEST submissions excluded', () => {
  const r = calculateInvalidLeadCap({
    countedSubmissions: 10, invalidClaims: 2, testSubmissions: 3, pricePerLead: 75,
  });
  assert.equal(r.testSubmissionsExcluded, 3);
  assert.equal(r.creditCap, 2);
  assert.equal(r.overCapClaims, 0);
  assert.equal(r.overCapRequiresRedactedEvidenceAndWrittenConfirmation, false);
  assert.equal(r.amountDue, 600);
});

test('invalid cap: zero cycle and decimal price', () => {
  const empty = calculateInvalidLeadCap({
    countedSubmissions: 0, invalidClaims: 0, pricePerLead: 75,
  });
  assert.equal(empty.creditCap, 0);
  assert.equal(empty.amountDue, 0);

  const decimal = calculateInvalidLeadCap({
    countedSubmissions: 3, invalidClaims: 1, pricePerLead: 74.99,
  });
  assert.equal(decimal.creditCap, 1); // ceil(0.6)
  assert.equal(decimal.amountDue, 149.98);
});

test('invalid cap: rejects negative, fractional counts, and claims over counted', () => {
  assert.throws(
    () => calculateInvalidLeadCap({ countedSubmissions: -1, invalidClaims: 0, pricePerLead: 75 }),
    RangeError);
  assert.throws(
    () => calculateInvalidLeadCap({ countedSubmissions: 10.5, invalidClaims: 0, pricePerLead: 75 }),
    RangeError);
  assert.throws(
    () => calculateInvalidLeadCap({ countedSubmissions: 10, invalidClaims: 11, pricePerLead: 75 }),
    RangeError);
  assert.throws(
    () => calculateInvalidLeadCap({ countedSubmissions: '', invalidClaims: 0, pricePerLead: 75 }),
    TypeError);
  assert.throws(
    () => calculateInvalidLeadCap({ countedSubmissions: 10, invalidClaims: 1, pricePerLead: -75 }),
    RangeError);
  assert.throws(() => invalidCreditCap(-1), RangeError);
});

test('utm normalize: lowercase, spaces/underscores/dots become single hyphens', () => {
  assert.equal(normalizeUtmValue('  Roswell Roofing_Video 1.5 '), 'roswell-roofing-video-1-5');
  assert.equal(normalizeUtmValue('TikTok'), 'tiktok');
  assert.equal(normalizeUtmValue('--already--hyphenated--'), 'already-hyphenated');
  assert.equal(normalizeUtmValue(42), '42');
});

test('utm normalize: rejects empty and punctuation-only values', () => {
  assert.throws(() => normalizeUtmValue(''), RangeError);
  assert.throws(() => normalizeUtmValue('   '), RangeError);
  assert.throws(() => normalizeUtmValue('---'), RangeError);
  assert.throws(() => normalizeUtmValue(null), TypeError);
  assert.throws(() => normalizeUtmValue(undefined), TypeError);
});

test('utm url: builds normalized link and overwrites existing utm params', () => {
  const url = buildUtmUrl({
    baseUrl: 'https://example.com/start/?utm_source=old&ref=keep',
    source: 'TikTok',
    medium: 'Organic Social',
    campaign: 'Roswell Roofing',
    content: 'Video 01',
  });
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('utm_source'), 'tiktok');
  assert.equal(parsed.searchParams.get('utm_medium'), 'organic-social');
  assert.equal(parsed.searchParams.get('utm_campaign'), 'roswell-roofing');
  assert.equal(parsed.searchParams.get('utm_content'), 'video-01');
  assert.equal(parsed.searchParams.get('ref'), 'keep');
  assert.equal(url.match(/utm_source=/g).length, 1);
});

test('utm url: rejects missing fields and non-http(s) base URLs', () => {
  const base = { baseUrl: 'https://example.com/', source: 'tiktok', medium: 'organic-social', campaign: 'x' };
  assert.throws(() => buildUtmUrl({ ...base, baseUrl: '' }), TypeError);
  assert.throws(() => buildUtmUrl({ ...base, baseUrl: 'not a url' }), TypeError);
  assert.throws(() => buildUtmUrl({ ...base, baseUrl: 'javascript:alert(1)' }), RangeError);
  assert.throws(() => buildUtmUrl({ ...base, source: '' }), RangeError);
  assert.throws(() => buildUtmUrl({ ...base, campaign: undefined }), TypeError);
});

test('utm presets: known channels', () => {
  assert.deepEqual(UTM_PRESETS.tiktok, { source: 'tiktok', medium: 'organic-social' });
  assert.deepEqual(UTM_PRESETS.youtubeShorts, { source: 'youtube', medium: 'organic-social' });
});

test('utm batch: one link per code, per-item overrides', () => {
  const rows = buildUtmBatch({
    baseUrl: 'https://example.com/start/',
    source: 'tiktok',
    medium: 'organic-social',
    campaign: 'roswell-roofing',
    codes: ['Video 01', { code: 'video-02', source: 'instagram' }],
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].code, 'video-01');
  assert.ok(rows[0].url.includes('utm_campaign=roswell-roofing-video-01'));
  assert.ok(rows[1].url.includes('utm_source=instagram'));
  assert.ok(rows[1].url.includes('utm_campaign=roswell-roofing-video-02'));
});

test('utm batch: blank codes skipped, duplicates removed after normalization', () => {
  const batch = {
    baseUrl: 'https://example.com/start/',
    source: 'tiktok', medium: 'organic-social', campaign: 'roswell-roofing',
  };
  const rows = buildUtmBatch({ ...batch, codes: ['', 'Video 01', 'video_01', '  ', 'video-02'] });
  assert.deepEqual(rows.map((r) => r.code), ['video-01', 'video-02']);
});

test('utm batch: rejects empty code list and empty codes', () => {
  const batch = {
    baseUrl: 'https://example.com/start/',
    source: 'tiktok', medium: 'organic-social', campaign: 'roswell-roofing',
  };
  assert.throws(() => buildUtmBatch({ ...batch, codes: [] }), TypeError);
  assert.throws(() => buildUtmBatch({ ...batch, codes: [''] }), RangeError);
  assert.throws(() => buildUtmBatch({ ...batch, codes: [null] }), TypeError);
});

test('utm csv: header, rows, and quoting', () => {
  const csv = utmBatchToCsv([
    { code: 'video-01', url: 'https://example.com/?utm_content=video-01' },
    { code: 'weird,"code"', url: 'https://example.com/?a=1,b=2' },
  ]);
  assert.equal(
    csv,
    'code,url\n' +
    'video-01,https://example.com/?utm_content=video-01\n' +
    '"weird,""code""","https://example.com/?a=1,b=2"\n'
  );
  assert.throws(() => utmBatchToCsv('nope'), TypeError);
});
