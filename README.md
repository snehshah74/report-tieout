# Report tie-out

Before a monthly management report goes to the CFO or the board, this ties every number in it, and every figure in the commentary written on top of it, back to the general ledger. Where a number does not tie, it says why: which account, which entry, which mistake.

An output can look right and still be wrong. In the sample, revenue and net income both match the GL to the dollar, so the usual top-line check passes. But a new hosting account was counted under R&D instead of cost of revenue, so the gross margin in the commentary reads **74.1%, up 2.6 points**, when the books say **70.3%, down 1.2 points**. The two mistakes cancel in every total, which is why nobody notices.

## What it checks

Code does all of the checking and every number. The model only reads prose.

1. **Rebuild each report line from the journal lines.** It maps accounts to report lines, sums each month (only entries posted on or before the report pull date), and works out every subtotal the same way the report does.
2. **Find why each difference exists.** For every cell that does not tie, it looks for:
   - an account on the wrong line (two lines off by the same amount in opposite directions, traced to the account and its entries)
   - an account missing from the mapping
   - transposed digits
   - a total that does not add up to the lines above it
   - one journal entry the report missed
   - and says plainly when nothing explains a difference
3. **Point every inherited difference at its cause**, so a total that is off because of a line above it is not counted as a second problem.
4. **List entries posted after the pull** that are dated in a reported month, with what they would change.
5. **Check every figure in the commentary.** Each sentence is read into claims (a value, a change in % or $, a variance to budget, a share of revenue, a change in share). Code computes each one twice, once from the report's own cells and once from the books, and gives a verdict:
   - **ties**: matches the books
   - **report only**: matches the report but not the books, with the cause behind it
   - **wrong**: matches neither
   - **cannot check**: a forecast or a figure the P&L does not hold

The match uses the precision the sentence was written at: "$4.21M" allows ±$5K, "22%" allows ±0.5 points.

## How the agent works

The agent reads the commentary with tools: `get_overview`, `get_report`, `get_commentary`, `get_causes`, `lookup` (accounts and lines), `check_plan` (dry-run its reading and see the verdicts and rejections) and `submit_plan`. It never computes anything. The server rebuilds the whole result from the submitted reading and drops any claim that:

- quotes a figure that is not written in that sentence
- names a line the report does not have
- states a direction the sentence does not give
- uses the wrong unit for its kind

A model cannot change a number, a verdict or a cause. If it does not finish, the page falls back to a simple pattern reading (one figure per sentence) and says so. With no model key, the built-in sample uses a stored reading and anything else uses the pattern reading.

## Try it

Open `docs/index.html` (or `npm start` and go to http://localhost:3000). The sample is a made-up company, Alder Peak Software, with November and October 2026 and a November budget. Files are in `demo/`:

| File | What it is |
|---|---|
| `gl-journal-lines.csv` | 152 journal lines: entry id, date, posted date, account, debit, credit, memo |
| `account-mapping.csv` | account to report line |
| `management-report.csv` | the report: line, Nov 2026, Oct 2026, Budget Nov 2026 |
| `commentary.txt` | ten sentences of commentary |

What each layer finds on the sample:

| Check | Result |
|---|---|
| Top-line tie-out (revenue, net income) | Clean |
| Code checks, line by line | 5 causes behind 13 of 32 cells, 1 entry posted after the pull |
| Commentary read with patterns | 4 of 14 figures read, 2 match the report and not the books |
| Commentary read by the agent | 12 of 14 figures read, 7 match the report and not the books |

The five causes planted in the sample: a hosting account counted under R&D ($160,000), an account missing from the mapping in both months, transposed digits in October G&A ($612,400 for $621,400), and a budget opex total $10,000 higher than its lines. A $38,500 commission true-up was posted the day after the report was pulled.

Each table exports to CSV, and the page lists questions for the controller.

## Run it

```
npm test        # builds docs/ and demo/, then runs 49 tests (no network)
npm start       # local server on :3000
```

Copy `.env.example` to `.env` and set `GROQ_API_KEY` to have the agent read your own commentary. `GEMINI_API_KEY`, `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` work too.

## Deploy on Cloudflare

```
npx wrangler secret put GROQ_API_KEY
npx wrangler secret put ACCESS_CODE     # optional: ask visitors for a code before the agent runs
npm run deploy
```

`RUNS_PER_HOUR` limits agent runs per address, and `ALLOWED_ORIGIN` sets CORS if the page is hosted elsewhere (then set the backend URL in `docs/config.js`). Keys live only in Cloudflare secrets or `.env`, never in the repo.

## Limits

- Expenses must be shown as positive numbers in the report, with subtotals named "Total …", "Gross profit", "Operating income", "Income before tax" or "Net income". EBITDA-style add-backs are not supported.
- One current month, one prior month and one budget column.
- P&L only. It does not tie the balance sheet or cash, so the cash sentence is marked as one it cannot check.
- Files up to about 2 MB together, so export only the report months.
