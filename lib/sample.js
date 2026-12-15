'use strict';
// The made-up demo: Alder Peak Software, a B2B software company, closing November 2026.
// Four inputs, as a finance team would have them on the day the board pack goes out:
//   GL      the journal lines for October and November (plus a few early December ones), exported from the ERP
//   MAPPING the chart of accounts with the report line each account rolls up to, owned by the controller
//   REPORT  the management P&L that FP&A built by hand: November, October and the November budget
//   COMMENTARY the paragraph that goes on top of the report
// Planted problems, all invented: a new hosting account counted under R&D in the report (net income still ties),
// a transposed October G&A figure, a budget total that does not add up, an FX account missing from the mapping, and
// a November accrual posted the day after the report was pulled.

const PULLED_AT = '2026-12-05';

// Accounts: number, name, type. Balance-sheet accounts are the other side of each entry.
const ACCOUNTS = {
  1010: ['Operating cash', 'Bank'], 1200: ['Accounts receivable', 'Accounts Receivable'], 2000: ['Accounts payable', 'Accounts Payable'],
  2100: ['Accrued payroll', 'Other Current Liability'], 2150: ['Accrued commissions', 'Other Current Liability'], 2300: ['Income tax payable', 'Other Current Liability'],
  1400: ['Prepaid hosting', 'Other Current Asset'],
  4010: ['Subscription revenue', 'Income'], 4020: ['Professional services revenue', 'Income'], 4090: ['Discounts and refunds', 'Income'],
  5010: ['Hosting - AWS', 'Cost of Goods Sold'], 5155: ['Cloud hosting - committed spend', 'Cost of Goods Sold'], 5020: ['Customer support salaries', 'Cost of Goods Sold'],
  5030: ['Third-party software in product', 'Cost of Goods Sold'], 5110: ['Services staff salaries', 'Cost of Goods Sold'],
  6010: ['Sales salaries', 'Expense'], 6020: ['Commissions', 'Expense'], 6030: ['Marketing programs', 'Expense'],
  6110: ['Engineering salaries', 'Expense'], 6120: ['R&D tools', 'Expense'],
  6210: ['G&A salaries', 'Expense'], 6220: ['Rent', 'Expense'], 6230: ['Professional fees', 'Expense'], 6240: ['Insurance', 'Expense'], 6250: ['Software subscriptions', 'Expense'],
  7010: ['Interest income', 'Other Income'], 7020: ['Interest expense', 'Other Expense'], 7150: ['FX gain (loss)', 'Other Income'],
  8010: ['Income tax expense', 'Expense'],
};
// Monthly activity on each P&L account, in the account's normal direction (a negative number goes the other way).
const ACTIVITY = {
  '2026-10': { 4010: 3380000, 4090: -21500, 4020: 602000, 5010: 486000, 5020: 268000, 5030: 74700, 5110: 300000, 6010: 405000, 6020: 171000, 6030: 236000, 6110: 832000, 6120: 73000,
    6210: 309000, 6220: 96000, 6230: 109400, 6240: 41000, 6250: 66000, 7010: 39200, 7020: 12500, 7150: 2100, 8010: 41000 },
  '2026-11': { 4010: 3640000, 4090: -26000, 4020: 592000, 5010: 362000, 5155: 160000, 5020: 286000, 5030: 79000, 5110: 362000, 6010: 412000, 6020: 196000, 6030: 276000, 6110: 871000, 6120: 77000,
    6210: 318000, 6220: 96000, 6230: 118000, 6240: 41000, 6250: 67000, 7010: 41000, 7020: 12500, 7150: -6800, 8010: 46000 },
};
// How each account's activity is booked: offset account, memo, and the share of the month in each entry.
const HOW = {
  4010: [1200, 'Subscription invoices', [0.42, 0.33, 0.25]], 4090: [1200, 'Credit memos', [0.6, 0.4]], 4020: [1200, 'Services invoices', [0.55, 0.45]],
  5010: [2000, 'AWS invoice', [1]], 5155: [1400, 'Committed cloud spend, monthly draw', [0.4, 0.35, 0.25]], 5020: [2100, 'Support payroll', [0.5, 0.5]],
  5030: [2000, 'Embedded software licences', [1]], 5110: [2100, 'Services payroll', [0.5, 0.5]], 6010: [2100, 'Sales payroll', [0.5, 0.5]],
  6020: [2150, 'Commission accrual', [1]], 6030: [2000, 'Marketing programs', [0.45, 0.3, 0.25]], 6110: [2100, 'Engineering payroll', [0.5, 0.5]],
  6120: [2000, 'Developer tools', [0.6, 0.4]], 6210: [2100, 'G&A payroll', [0.5, 0.5]], 6220: [2000, 'Office rent', [1]], 6230: [2000, 'Audit and legal fees', [0.6, 0.4]],
  6240: [1010, 'Insurance premium', [1]], 6250: [2000, 'SaaS subscriptions', [0.7, 0.3]], 7010: [1010, 'Interest on deposits', [1]], 7020: [1010, 'Loan interest', [1]],
  7150: [1010, 'FX revaluation', [1]], 8010: [2300, 'Income tax provision', [1]],
};
const DAYS = [[8, 15, 28], [12, 26], [20]]; // entry days by number of parts, from the end of the list
const credit = t => /income/i.test(t);

function buildGL() {
  const lines = [['entry_id', 'date', 'posted', 'account', 'account_name', 'account_type', 'debit', 'credit', 'memo']];
  let seq = 0;
  const add = (id, date, posted, acct, dr, cr, memo) => { const a = ACCOUNTS[acct]; lines.push([id, date, posted, acct, a[0], a[1], dr ? dr.toFixed(2) : '', cr ? cr.toFixed(2) : '', memo]); };
  const entry = (date, posted, plAcct, amount, memo) => {
    const id = 'JE-' + String(10400 + (++seq)); const [off] = HOW[plAcct]; const normalCredit = credit(ACCOUNTS[plAcct][1]);
    // A positive amount goes in the account's normal direction.
    const plDebit = normalCredit ? amount < 0 : amount > 0, v = Math.abs(amount);
    if (plDebit) { add(id, date, posted, plAcct, v, 0, memo); add(id, date, posted, off, 0, v, memo); } else { add(id, date, posted, off, v, 0, memo); add(id, date, posted, plAcct, 0, v, memo); }
  };
  for (const month of Object.keys(ACTIVITY)) {
    const last = month === '2026-10' ? 31 : 30;
    for (const [acct, total] of Object.entries(ACTIVITY[month])) {
      const [, memo, parts] = HOW[acct]; const days = parts.length === 3 ? DAYS[0] : parts.length === 2 ? DAYS[1] : [last];
      let left = total;
      parts.forEach((p, i) => {
        const amt = i === parts.length - 1 ? left : Math.round(total * p / 100) * 100; left -= amt;
        const day = Math.min(days[i], last), date = month + '-' + String(day).padStart(2, '0');
        const pd = new Date(Date.parse(date) + (day === last ? 3 : 1) * 864e5).toISOString().slice(0, 10);
        entry(date, pd, +acct, amt, memo + ' ' + month.slice(5) + '/' + String(day).padStart(2, '0'));
      });
    }
  }
  // Posted after the report was pulled on December 5, dated November 30.
  entry('2026-11-30', '2026-12-06', 6020, 38500, 'True-up: Q4 enterprise commissions, November');
  // December entries, which belong to no reported month.
  entry('2026-12-01', '2026-12-02', 6220, 96000, 'Office rent 12/01');
  entry('2026-12-01', '2026-12-02', 6240, 41000, 'Insurance premium 12/01');
  return lines.map(r => r.map(c => /[",]/.test(String(c)) ? '"' + String(c).replace(/"/g, '""') + '"' : c).join(',')).join('\n') + '\n';
}

const GL = buildGL();

// The controller's mapping. 7150 FX gain (loss) was opened in October and never added.
const MAPPING = `account,account_name,report_line
4010,Subscription revenue,Subscription revenue
4090,Discounts and refunds,Subscription revenue
4020,Professional services revenue,Services revenue
5010,Hosting - AWS,Cost of subscription
5155,Cloud hosting - committed spend,Cost of subscription
5020,Customer support salaries,Cost of subscription
5030,Third-party software in product,Cost of subscription
5110,Services staff salaries,Cost of services
6010,Sales salaries,Sales and marketing
6020,Commissions,Sales and marketing
6030,Marketing programs,Sales and marketing
6110,Engineering salaries,Research and development
6120,R&D tools,Research and development
6210,G&A salaries,General and administrative
6220,Rent,General and administrative
6230,Professional fees,General and administrative
6240,Insurance,General and administrative
6250,Software subscriptions,General and administrative
7010,Interest income,Other income (expense)
7020,Interest expense,Other income (expense)
8010,Income tax expense,Income tax
`;

// The report as FP&A sent it. November puts 5155 under R&D; October G&A was typed 612,400; the budget's operating
// expense total was typed 2,560,000 (its lines add up to 2,550,000), and the rows below it use the typed total.
const REPORT = `line,Nov 2026,Oct 2026,Budget Nov 2026
Subscription revenue,"3,614,000","3,358,500","3,580,000"
Services revenue,"592,000","602,000","600,000"
Total revenue,"4,206,000","3,960,500","4,180,000"
Cost of subscription,"727,000","828,700","880,000"
Cost of services,"362,000","300,000","360,000"
Total cost of revenue,"1,089,000","1,128,700","1,240,000"
Gross profit,"3,117,000","2,831,800","2,940,000"
Sales and marketing,"884,000","812,000","900,000"
Research and development,"1,108,000","905,000","1,000,000"
General and administrative,"640,000","612,400","650,000"
Total operating expenses,"2,632,000","2,329,400","2,560,000"
Operating income,"485,000","502,400","380,000"
Other income (expense),"21,700","28,800","25,000"
Income before tax,"506,700","531,200","405,000"
Income tax,"46,000","41,000","45,000"
Net income,"460,700","490,200","360,000"
`;

const COMMENTARY = `November revenue was $4.21M, up 6.2% from October. Subscription revenue reached $3.61M as two enterprise renewals closed early. Gross margin expanded to 74.1%, up 2.6 points from October, as hosting costs came down. Operating expenses were $2.63M, $72K over budget, mostly from R&D hiring. R&D rose 22% as we added two engineers to the platform team. G&A grew 4.5% from October, in line with plan. Sales and marketing was 21% of revenue. Net income was $461K against a $360K budget. We ended November with $18.4M in cash. We expect December revenue above $4.4M.`;

// A stored reading of the commentary, used for the sample when no model key is set. It is what a careful reader
// (and the agent, in testing) takes from the paragraph: one claim per number, with the line and the comparison.
const READING = {
  claims: [
    { sentence: 1, line: 'Total revenue', kind: 'value', stated: '$4.21M' },
    { sentence: 1, line: 'Total revenue', kind: 'change_pct', stated: '6.2%', direction: 'up' },
    { sentence: 2, line: 'Subscription revenue', kind: 'value', stated: '$3.61M' },
    { sentence: 3, line: 'Gross profit', kind: 'share', stated: '74.1%' },
    { sentence: 3, line: 'Gross profit', kind: 'share_change', stated: '2.6 points', direction: 'up' },
    { sentence: 4, line: 'Total operating expenses', kind: 'value', stated: '$2.63M' },
    { sentence: 4, line: 'Total operating expenses', kind: 'vs_budget_abs', stated: '$72K', direction: 'over' },
    { sentence: 5, line: 'Research and development', kind: 'change_pct', stated: '22%', direction: 'up' },
    { sentence: 6, line: 'General and administrative', kind: 'change_pct', stated: '4.5%', direction: 'up' },
    { sentence: 7, line: 'Sales and marketing', kind: 'share', stated: '21%' },
    { sentence: 8, line: 'Net income', kind: 'value', stated: '$461K' },
    { sentence: 8, line: 'Net income', kind: 'value', period: 'budget', stated: '$360K' },
  ],
  not_checkable: [
    { sentence: 9, reason: 'Cash is a balance-sheet figure; the P&L and its accounts cannot confirm it.' },
    { sentence: 10, reason: 'A forecast for December, not a reported number.' },
  ],
  questions: [
    { sentence: 3, question: 'The commentary credits lower hosting costs for the margin gain. Was the new committed-spend hosting account meant to move out of cost of revenue?' },
    { sentence: 5, question: 'Does the 22% R&D increase include the committed cloud spend, or only the two engineering hires?' },
  ],
  summary: 'Revenue and net income tie, but seven of the twelve numbers in the commentary match the report and not the books, starting with gross margin.',
};

module.exports = { GL, MAPPING, REPORT, COMMENTARY, READING, PULLED_AT, ACTIVITY, ACCOUNTS };
