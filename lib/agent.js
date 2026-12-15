'use strict';
// The agent reads the commentary on top of the report and turns each figure in it into a claim the code can check:
// which report line it is about, what kind of figure it is (a value, a change from last month, a gap to budget, a
// share of revenue) and the figure exactly as written. Code has already rebuilt every report line from the GL and
// found the cause of each difference; it computes every claim's figure and the verdict. The agent calls check_plan,
// fixes what was rejected, then submits. The server rebuilds the result from the submission through build(), so a
// figure that is not in the sentence, a line that is not in the report, or a direction the sentence does not state
// never reaches the result.
const { makeClient } = require('./llm'); const D = require('./domain');

const CLAIM = { type: 'object', properties: {
  sentence: { type: 'integer', description: 'The commentary sentence the figure is in' },
  line: { type: 'string', description: 'The report line the figure is about, as get_report names it. Gross margin is Gross profit; operating expenses is Total operating expenses.' },
  kind: { type: 'string', enum: ['value', 'change_pct', 'change_abs', 'vs_budget_abs', 'vs_budget_pct', 'share', 'share_change'], description: 'value: the line in a month. change_pct / change_abs: this month against last month. vs_budget_abs / vs_budget_pct: this month against budget. share: the line as a percent of another line (revenue unless "of" says otherwise), such as a margin. share_change: the change in that share, in points.' },
  stated: { type: 'string', description: 'The figure exactly as the sentence writes it, such as "$4.21M", "6.2%" or "2.6 points"' },
  direction: { type: 'string', enum: ['up', 'down', 'over', 'under'], description: 'For changes (up or down) and budget gaps (over or under), from the sentence\'s own words' },
  period: { type: 'string', enum: ['current', 'prior', 'budget'], description: 'For value and share: which column. Default current.' },
  of: { type: 'string', description: 'For share kinds, the denominator line if it is not revenue' } }, required: ['sentence', 'line', 'kind', 'stated'] };
const PLAN = { claims: { type: 'array', items: CLAIM },
  not_checkable: { type: 'array', items: { type: 'object', properties: { sentence: { type: 'integer' }, reason: { type: 'string', description: 'One plain sentence: why the P&L cannot confirm it (a balance-sheet figure, a forecast, headcount)' } }, required: ['sentence', 'reason'] } } };

const TOOLS = [
  { name: 'get_overview', description: 'What was sent: the report columns (current month, prior month, budget), the report lines, journal line count, when the report was pulled, whether revenue and net income tie to the GL, and how many causes and late entries the checks found.', input_schema: { type: 'object', properties: {} } },
  { name: 'get_report', description: 'Every report line with its reported value and the value rebuilt from the GL (for the budget column: what its own lines add up to), per column.', input_schema: { type: 'object', properties: {} } },
  { name: 'get_commentary', description: 'The commentary, one numbered sentence each, with the figures the code found in each sentence. Every figure needs a claim, or its sentence needs a not_checkable entry.', input_schema: { type: 'object', properties: {} } },
  { name: 'get_causes', description: 'Every difference between the report and the GL that the checks found, with its cause, and entries posted after the report was pulled.', input_schema: { type: 'object', properties: {} } },
  { name: 'lookup', description: 'Give "accounts" (account numbers) for their names, the line they map to and their journal lines in the current month, or "line" for the accounts that map to a report line.', input_schema: { type: 'object', properties: { accounts: { type: 'array', items: { type: 'string' } }, line: { type: 'string' } } } },
  { name: 'check_plan', description: 'Checks your reading. Returns each claim with the figure from the books, the figure from the report and a verdict (ties, report only, wrong), what was rejected and why, and figures in the commentary no claim covers.', input_schema: { type: 'object', properties: PLAN } },
  { name: 'submit_plan', description: 'Submit once, at the end. Same fields as check_plan plus "questions" for the controller and a one-sentence "summary".', input_schema: { type: 'object', properties: Object.assign({}, PLAN, {
    questions: { type: 'array', items: { type: 'object', properties: { question: { type: 'string' }, sentence: { type: 'integer' } }, required: ['question'] } },
    summary: { type: 'string', description: 'One plain sentence for the CFO, using only figures the tools returned' } }) } },
];

const SYSTEM = `You help a finance team check a management report before it goes to the CFO and the board. They sent the GL journal lines, the mapping of accounts to report lines, the report, and the commentary written on top of it. Code has already rebuilt every report line from the GL and found the cause of each difference.

Your job is to read the commentary:
- claims: one claim for every figure in it. "Revenue was $4.21M, up 6.2%" is two claims on Total revenue: a value and a change_pct with direction up. "Gross margin of 74.1%" is a share claim on Gross profit. "$72K over budget" is a vs_budget_abs claim with direction over. "$360K budget" is a value claim with period budget.
- not_checkable: a sentence whose figures the P&L cannot confirm, such as cash, headcount, bookings or a forecast, with one plain reason.
- questions: wording the controller should look at, such as a reason the commentary gives that the causes contradict, in one plain sentence each.
- summary: one sentence for the CFO.

Rules:
- Copy each figure exactly as the sentence writes it. Use the line names get_report gives. Never compute a figure yourself; code does every number.
- The direction comes from the sentence's own words. If a sentence is unclear, take the more cautious reading and ask about it.
- Call check_plan before you submit, fix what it rejected, and cover every figure it lists as unread. Finish by calling submit_plan once.
- Plain language, no exclamation marks.`;

function runTool(name, input, ctx) {
  input = input || {}; const rb = D.rebuild(ctx), lab = c => c ? c.header : null;
  if (name === 'get_overview') return { columns: { current: lab(ctx.current), prior: lab(ctx.prior), budget: lab(ctx.budget) }, lines: ctx.lines.map(l => l.name), journal_lines: ctx.entries.length, accounts_mapped: ctx.mapping.size,
    report_pulled: ctx.pulledAt || 'not given', revenue_ties: rb.topline.revenue && rb.topline.revenue.ties, net_income_ties: rb.topline.net_income && rb.topline.net_income.ties, causes_found: rb.groups.length, late_entries: rb.late.length, commentary_sentences: ctx.sentences.length };
  if (name === 'get_report') return { lines: ctx.lines.map((l, i) => ({ line: l.name, kind: l.kind === 'detail' ? 'line' : 'subtotal', values: Object.fromEntries(ctx.cols.map(c => { const x = rb.cellv[c.key][i]; return [c.header, { reported: x.reported, [c.kind === 'budget' ? 'adds_up_to' : 'from_gl']: x.books }]; })) })) };
  if (name === 'get_commentary') return { sentences: ctx.sentences.map(s => ({ sentence: s.n, text: s.text, figures: s.numbers })) };
  if (name === 'get_causes') return { causes: rb.groups.map(g => ({ cause: g.id, period: g.period, type: g.type, lines: g.lines, text: g.text })), late_entries: rb.late.map(l => l.text) };
  if (name === 'lookup') {
    const out = {};
    if (Array.isArray(input.accounts)) out.accounts = input.accounts.slice(0, 20).map(a => { a = String(a).replace(/\s+/g, '').slice(0, 20); const x = ctx.accounts.get(a); if (!x) return { account: a, status: 'not in the GL or the mapping' };
      return { account: a, name: x.name, type: x.type, maps_to: ctx.mapping.get(a) || 'not in the mapping', entries: ctx.entries.filter(e => e.account === a && e.date.slice(0, 7) === ctx.current.month).slice(0, 10).map(e => ({ id: e.id, date: e.date, posted: e.posted, debit: e.dr, credit: e.cr, memo: e.memo })) }; });
    if (input.line) { const l = ctx.lines.find(x => x.key === String(input.line).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim()); out.line = l ? { line: l.name, accounts: (l.accounts || []).map(a => a + ' ' + ((ctx.accounts.get(a) || {}).name || '')) } : { error: 'Not a report line.' }; }
    return Object.keys(out).length ? out : { error: 'Give accounts or a line.' };
  }
  if (name === 'check_plan') {
    const ev = D.evalClaims(ctx, input);
    return { claims: ev.claims.map(c => ({ sentence: c.sentence, line: c.line, kind: c.kind, stated: (c.direction ? c.direction + ' ' : '') + c.stated, books: c.books_shown, report: c.report_shown, verdict: c.verdict, causes: c.because })),
      rejected: ev.rejected, unread: ev.unread.map(u => 'sentence ' + u.sentence + ': ' + u.number), not_checkable: ev.not_checkable.map(x => x.sentence) };
  }
  return { error: 'Unknown tool.' };
}
const describe = (n, i, o) => o && o.error ? n + ': ' + o.error
  : n === 'get_overview' ? 'Read the overview: ' + o.lines.length + ' report lines, ' + o.journal_lines + ' journal lines, ' + o.causes_found + ' causes found'
  : n === 'get_report' ? 'Read the report against the GL: ' + o.lines.length + ' lines'
  : n === 'get_commentary' ? 'Read the commentary: ' + o.sentences.length + ' sentences, ' + o.sentences.reduce((s, x) => s + x.figures.length, 0) + ' figures'
  : n === 'get_causes' ? 'Read ' + o.causes.length + ' causes and ' + o.late_entries.length + ' late entries'
  : n === 'lookup' ? 'Looked up ' + (o.accounts ? o.accounts.length + ' accounts' : '') + (o.accounts && o.line ? ' and ' : '') + (o.line ? 'a line' : '')
  : n === 'check_plan' ? 'Checked a reading: ' + o.claims.length + ' claims, ' + o.claims.filter(c => c.verdict === 'ties').length + ' tie, ' + o.claims.filter(c => c.verdict !== 'ties').length + ' do not, ' + o.rejected.length + ' rejected, ' + o.unread.length + ' figures unread' : n;

async function runAgent(o) {
  const ctx = o.ctx, client = o.client || makeClient(o.llm, { fetchImpl: o.fetchImpl, sleep: o.sleep }), maxTurns = o.maxTurns || 12;
  client.start(SYSTEM, TOOLS, 'Report for ' + D.monthLabel(ctx.current.month) + ': ' + ctx.lines.length + ' lines, ' + ctx.entries.length + ' journal lines, ' + ctx.sentences.length + ' commentary sentences.\n\nRead the overview, the report and the commentary, check your reading, then submit it.');
  const trace = [], usage = { input: 0, output: 0 }; let sub = null;
  for (let t = 0; t < maxTurns && !sub; t++) {
    if (t === maxTurns - 2) client.nudge('You are almost out of turns. Call submit_plan now with your best reading.');
    const x = await client.step(); usage.input += x.usage.input; usage.output += x.usage.output;
    if (!x.calls.length) { client.nudge('Call a tool. When you are done, call submit_plan.'); continue; }
    const results = [];
    for (const c of x.calls) {
      if (c.name === 'submit_plan') { sub = c.input || {}; trace.push({ tool: 'submit_plan', note: 'Reading submitted' }); results.push({ id: c.id, content: 'Received.' }); continue; }
      const out = runTool(c.name, c.input || {}, ctx); trace.push({ tool: c.name, note: describe(c.name, c.input || {}, out) }); results.push({ id: c.id, content: JSON.stringify(out).slice(0, 14000) });
    }
    client.addResults(results);
  }
  if (!sub) { const b = D.build(ctx, D.keywordReading(ctx), 'rules'); b.note = 'The agent did not finish, so the commentary was read with simple patterns instead.'; return { result: b, trace, usage }; }
  return { result: D.build(ctx, sub, 'agent'), trace, usage, model: client.label };
}

module.exports = { TOOLS, SYSTEM, runTool, runAgent };
