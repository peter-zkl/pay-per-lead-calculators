# Local Lead Calculators — Open Calculation Logic

The public formulas behind three free tools for local service businesses
that buy leads per submission. This repository contains only the
calculation logic (`src/calculators.js`) and its tests — no server code,
no accounts, no data collection.

Live tools that use this logic:

- Lead economics calculator — https://aivideoleads.com/tools/lead-economics-calculator/
- Invalid-lead credit cap calculator — https://aivideoleads.com/tools/invalid-lead-credit-cap-calculator/
- UTM link builder for local campaigns — https://learn.aivideoleads.com/tools/utm-link-builder/

## Why publish the formulas?

A per-lead price means little on its own. What decides whether it works
is the buyer's own job value, margin, contact rate, and close rate — and
the rules for which submissions count as invalid. Publishing the exact
arithmetic lets anyone check a quote, a bill, or a credit rule instead of
taking it on trust. No industry averages are invented here: every result
comes only from numbers the user enters.

**This project does not predict lead volume, close rates, or income.**
Expected values below are arithmetic on user-supplied inputs, not
forecasts. A fractional expected job count is an average over many leads,
not a promise that part of a job will close.

## Privacy

- The live tools run entirely in the visitor's browser. Inputs are not
  collected, sent, stored, or tracked; there is no signup and no
  analytics on the values entered.
- The invalid-lead calculator takes **counts only** — never a homeowner's
  name, phone number, or address. Do not enter personal data into any of
  these tools; none of the formulas need it.
- The functions in `src/calculators.js` are pure: no network calls, no
  storage, no environment access.

## 1. Pay-per-lead economics

Inputs (rates are percentages, 0–100):

| Input | Meaning |
|---|---|
| `averageJobValue` | Average revenue per closed job |
| `grossMarginPercent` | Gross profit ÷ job value, before lead cost |
| `contactRatePercent` | Contacted leads ÷ all leads |
| `closeRatePercent` | Closed jobs ÷ **contacted** leads |
| `pricePerLead` | Price charged per counted lead |
| `leadCount` | Leads in the period (optional, default 1) |

Formulas:

```
grossProfitPerJob         = averageJobValue × grossMarginPercent / 100
expectedClosedJobsPerLead = (contactRatePercent / 100) × (closeRatePercent / 100)
maxPayablePricePerLead    = grossProfitPerJob × expectedClosedJobsPerLead
costPerClosedJob          = pricePerLead / expectedClosedJobsPerLead
breakEvenCloseRatePercent = pricePerLead
                            / (grossProfitPerJob × contactRatePercent / 100) × 100
expectedGrossProfitAfterLeadCost
                          = grossProfitPerJob × expectedClosedJobs
                            − pricePerLead × leadCount
```

- `maxPayablePricePerLead` is the break-even ceiling: paying exactly that
  price leaves zero expected gross profit after lead cost, before rent,
  labour overheads, taxes, or any other cost. A sustainable price must
  sit below it.
- `costPerClosedJob` is `null` when the contact or close rate is 0
  (no job is expected to close, so the figure is undefined, not zero).
- `breakEvenCloseRatePercent` is `null` when break-even is unreachable
  (margin or contact rate is 0); a value over 100 means break-even is
  impossible at that price even if every contacted lead closes.
- Money results are rounded to cents; rates and expected job counts are
  returned unrounded.
- `buildSensitivityTable(baseInput, closeRatePercents)` returns one row
  per close rate (duplicates removed) showing how the ceiling, cost per
  closed job, and per-lead result move as the close rate changes.

Validation: empty/missing/non-numeric input throws `TypeError`;
negative values, a zero job value, rates over 100%, or a fractional
`leadCount` throw `RangeError`. Decimals are accepted everywhere except
counts.

### Example (illustrative numbers only)

```js
const { calculateLeadEconomics, buildSensitivityTable } = require('./src/calculators.js');

// Example: $10,000 average job, 40% gross margin, 50% of leads contacted,
// 20% of contacted leads close, $75 per lead, 20 leads.
const result = calculateLeadEconomics({
  averageJobValue: 10000,
  grossMarginPercent: 40,
  contactRatePercent: 50,
  closeRatePercent: 20,
  pricePerLead: 75,
  leadCount: 20,
});
// result.grossProfitPerJob                  -> 4000
// result.expectedClosedJobs                 -> 2     (expected value)
// result.maxPayablePricePerLead             -> 400   (break-even ceiling)
// result.costPerClosedJob                   -> 750
// result.breakEvenCloseRatePercent          -> 3.75
// result.expectedGrossProfitAfterLeadCost   -> 6500

buildSensitivityTable(
  { averageJobValue: 10000, grossMarginPercent: 40,
    contactRatePercent: 50, pricePerLead: 75 },
  [10, 20, 30]
);
// Example rows: close rate 10% -> ceiling $200; 20% -> $400; 30% -> $600.
```

These Example figures show how the arithmetic works. They are not
typical values, benchmarks, or a prediction for any business.

## 2. Invalid-lead credit cap

Rule: in one billing cycle, standard invalid-lead credits are capped at
**20% of counted submissions, rounded up**. Claims above the cap are not
credited automatically; they require redacted evidence plus written
confirmation from both sides. TEST submissions are never counted.

```
creditCap        = ceil(0.20 × countedSubmissions)
creditableClaims = min(invalidClaims, creditCap)
overCapClaims    = max(0, invalidClaims − creditCap)
billableLeads    = countedSubmissions − creditableClaims
amountDue        = billableLeads × pricePerLead
creditAmount     = creditableClaims × pricePerLead
```

`calculateInvalidLeadCap({ countedSubmissions, invalidClaims,
testSubmissions, pricePerLead })` returns the cap, the creditable and
over-cap claim counts, and the billing impact (gross amount, credit
amount, amount due). `testSubmissions` are reported back as excluded and
never enter any figure. Counts must be whole numbers ≥ 0, and
`invalidClaims` cannot exceed `countedSubmissions`.

### Example (illustrative numbers only)

```js
const { calculateInvalidLeadCap } = require('./src/calculators.js');

// Example: 23 counted submissions, 7 invalid claims, $75 per lead.
calculateInvalidLeadCap({ countedSubmissions: 23, invalidClaims: 7, pricePerLead: 75 });
// creditCap = ceil(0.20 × 23) = 5
// creditableClaims = 5, overCapClaims = 2 (evidence + written confirmation)
// billableLeads = 18, creditAmount = $375, amountDue = $1,350
```

## 3. UTM naming and batch generation

For campaigns that post the same offer across many videos and placements,
each placement gets **one code**, appended to `utm_campaign` as
`<campaign>-<code>`, so a submission can be traced back to the exact
placement — by code, not by anyone's personal data.

Naming rule for every UTM value: lowercase ASCII letters, digits, and
single hyphens. Normalization trims, lowercases, and replaces every run
of other characters (spaces, underscores, dots, punctuation) with one
hyphen:

```
"Roswell Roofing_Video 1.5" -> "roswell-roofing-video-1-5"
```

- `normalizeUtmValue(value)` applies the rule; a value with no letter or
  digit (including one written only in non-ASCII characters) is rejected
  — use ASCII codes.
- `buildUtmUrl({ baseUrl, source, medium, campaign, term?, content? })`
  requires an `http(s)` base URL and non-empty source/medium/campaign.
  Existing `utm_*` parameters on the base URL are overwritten, never
  duplicated; other parameters are preserved.
- `buildUtmBatch({ baseUrl, source, medium, campaign, codes })` builds
  one link per code, appending the normalized code to the campaign
  (`roswell-roofing` + `video-01` → `roswell-roofing-video-01`), matching
  the live tool. Codes may be strings or `{ code, source?, medium?,
  campaign?, term?, content? }` objects whose fields override the batch
  defaults. Blank codes are skipped and duplicates — including duplicates
  that only appear after normalization (`"Video 01"` vs `"video_01"`) —
  are removed, preserving first-seen order.
- `UTM_PRESETS` provides source/medium pairs for common local-campaign
  channels (`tiktok`, `instagram`, `youtubeShorts`, all
  `organic-social`); the placement code still distinguishes each video.
- `utmBatchToCsv(rows)` serializes batch rows as `code,url` CSV with
  standard quoting, for a reconciliation ledger.

### Example (illustrative numbers only)

```js
const { buildUtmBatch, utmBatchToCsv, UTM_PRESETS } = require('./src/calculators.js');

// Example: two videos for one city campaign.
const rows = buildUtmBatch({
  baseUrl: 'https://example.com/start/',
  ...UTM_PRESETS.tiktok,
  campaign: 'roswell-roofing',
  codes: ['Video 01', { code: 'video-02', source: 'instagram' }],
});
// rows[0].url -> https://example.com/start/?utm_source=tiktok
//   &utm_medium=organic-social&utm_campaign=roswell-roofing-video-01
console.log(utmBatchToCsv(rows));
```

## Running the tests

No dependencies. Requires Node.js 18 or newer:

```sh
node --test test/calculators.test.js
```

The suite covers the worked Examples above plus edge cases: zero and
100% rates, empty/missing/non-numeric input, negative values, rates over
100%, decimal money and rates, fractional counts, `ceil` cap rounding,
TEST exclusion, blank/duplicate placement codes, and CSV quoting.

## Scope and limits

- Calculation logic only. This repository intentionally contains no
  website, server, database, form-handling, or counting code.
- Results are only as good as the inputs. If a business does not know its
  contact or close rate, the sensitivity table shows the range of
  outcomes instead of a single invented average.
- Nothing here is financial, legal, or tax advice.

## Maintainer

Maintained by Eric Zhang (AI Video Leads), author of the live tools
linked above.

## License

MIT — see `LICENSE`.
