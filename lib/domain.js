'use strict';
// Report tie-out: checks a management report against the accounting data it came from, before it goes out.
// A finance team has three things on the day the pack goes out: the GL journal lines exported from the ERP, the
// mapping of accounts to report lines, and the report FP&A built (plus the commentary on top of it).
// This file does every check and every number: it rebuilds each report line from the journal lines, checks that the
// report adds up, finds the cause of each difference (an account counted on the wrong line, an account missing from
// the mapping, transposed digits, a total that does not add up, an entry posted after the report was pulled), and
// computes what each number in the commentary should have been.
// The model only reads the commentary's prose into claims ("Gross margin expanded to 74.1%, up 2.6 points" is a
// margin claim and a change claim on Gross profit). Nothing it says reaches the result without passing evalClaims().

const S = require('./sample');
const MAX = { gl: 60000, mapping: 5000, report: 300, sentences: 120 };

const clean = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n || 160);
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
const round2 = x => Math.round(x * 100) / 100;
const TOL = 1; // dollars: report cells are whole dollars

function splitCSV(text) {
  text = String(text || '').replace(/^﻿/, ''); const first = text.split(/\r?\n/)[0] || '';
  const cnt = c => first.split(c).length - 1; const d = [',', '\t', '|', ';'].sort((a, b) => cnt(b) - cnt(a))[0];
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (c === undefined) { row.push(cur); if (row.some(x => x.trim())) rows.push(row); break; }
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === d) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some(x => x.trim())) rows.push(row); row = []; }
    else cur += c;
  }
  return rows;
}
const hkey = x => clean(x).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
function columns(header, spec) { const h = header.map(hkey); const out = {}; for (const [k, names] of Object.entries(spec)) out[k] = h.findIndex(x => names.includes(x)); return out; }
const cell = (r, i) => i >= 0 ? clean(r[i]) : '';
// "1,234.50", "$1,234", "(1,234)" and "-1234" all read as numbers; blank is null.
function money(v) {
  let s = String(v == null ? '' : v).trim(); if (!s) return null;
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s.replace(/^\$/, '')); s = s.replace(/[()$,\s]/g, '').replace(/^-/, '');
  const n = parseFloat(s); return isFinite(n) ? (neg ? -n : n) : null;
}
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// A report column header to "YYYY-MM": "Nov 2026", "November 2026", "2026-11", "11/2026".
function monthOf(h) {
  const t = clean(h).toLowerCase(); let m;
  if ((m = t.match(/(\d{4})[-\/](\d{1,2})\b/))) return m[1] + '-' + m[2].padStart(2, '0');
  if ((m = t.match(/\b(\d{1,2})[-\/](\d{4})\b/))) return m[2] + '-' + m[1].padStart(2, '0');
  if ((m = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*'?(\d{4}|\d{2})\b/))) return (m[2].length === 2 ? '20' + m[2] : m[2]) + '-' + String(MONTHS.indexOf(m[1]) + 1).padStart(2, '0');
  return null;
}
const monthLabel = k => { const [y, m] = k.split('-'); return ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][+m - 1] + ' ' + y; };
const lineKey = s => clean(s).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
const SUBTOTAL_RE = /^(total|net (income|loss|profit|earnings))\b|gross (profit|margin)|operating (income|loss|profit)|income before|profit before|loss before|^ebit/;
const PL_TYPE = /income|revenue|expense|cost|cogs/i;
const creditType = t => /income|revenue|gain/i.test(t) && !/expense/i.test(t);
// Words people use for report lines in commentary.
const ALIASES = { 'total revenue': ['revenue', 'revenues', 'total revenues', 'sales', 'net revenue', 'top line'], 'total cost of revenue': ['cogs', 'cost of revenue', 'cost of sales', 'cost of goods sold'],
  'gross profit': ['gross margin', 'gross profit'], 'total operating expenses': ['operating expenses', 'opex', 'operating costs', 'total opex'], 'operating income': ['operating profit', 'ebit'],
  'research and development': ['r and d', 'rd', 'r d', 'engineering'], 'sales and marketing': ['s and m', 'sm', 'go to market'], 'general and administrative': ['g and a', 'ga', 'g a'],
  'net income': ['net profit', 'bottom line', 'net earnings', 'profit'], 'income before tax': ['pretax income', 'pre tax income', 'ebt'] };

// Number tokens in commentary: "$4.21M", "6.2%", "2.6 points", "$461K", "1,250". Years and small counts are skipped.
const NUM_RE = /(\$\s?)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(%|percent\b|percentage points?\b|points?\b|pts\b|pp\b|bps\b|basis points\b|[kmb]\b|million\b|thousand\b|billion\b)?/gi;
function numbersIn(text) {
  const out = []; let m; NUM_RE.lastIndex = 0;
  while ((m = NUM_RE.exec(String(text || '')))) {
    const tok = m[0].trim(), whole = m[2].replace(/,/g, ''), suf = (m[4] || '').toLowerCase();
    if (!m[1] && !suf && !m[3] && (/^(19|20)\d{2}$/.test(whole) || +whole < 100)) continue; // a year or a plain count like "two" written as 2
    out.push(tok);
  }
  return out;
}
const normTok = s => String(s || '').toLowerCase().replace(/[\s$]/g, '').replace(/percent/g, '%').replace(/percentagepoints?|points?|pts|pp/g, 'pts');
// Reads a stated figure: its value, its unit ($, %, pts) and how precise it is (half its last digit).
function parseStated(text) {
  const t = String(text || ''); NUM_RE.lastIndex = 0; const m = NUM_RE.exec(t); if (!m) return null;
  const suf = (m[4] || '').toLowerCase(), dec = m[3] ? m[3].length - 1 : 0;
  let v = parseFloat(m[2].replace(/,/g, '') + (m[3] || '')), scale = 1, unit = '$';
  if (/^(k|thousand)/.test(suf)) scale = 1e3; else if (/^(m|million)/.test(suf)) scale = 1e6; else if (/^(b|billion)$/.test(suf) && suf !== 'bps') scale = 1e9;
  if (suf === '%' || suf === 'percent') unit = '%'; else if (/^(points?|pts|pp|percentage points?)$/.test(suf)) unit = 'pts'; else if (/bps|basis/.test(suf)) { unit = 'pts'; scale = 0.01; }
  const precision = Math.pow(10, -dec) * scale;
  return { value: v * scale, unit, tol: unit === '$' ? Math.max(precision / 2, 0.5) : precision / 2 + 1e-9, dec, scale };
}
function sentencesOf(text) {
  const t = String(text || '').replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim(); if (!t) return [];
  // Split after . ! ? followed by a space and a capital or digit, but not inside numbers like 4.21 or after "vs.".
  const parts = t.split(/(?<=[.!?])\s+(?=[A-Z0-9"$(])/).filter(Boolean);
  return parts.slice(0, MAX.sentences).map((s, i) => ({ n: i + 1, text: clean(s, 500), numbers: numbersIn(s) }));
}

// Reads the inputs. All empty means the built-in sample.
function prepare(body) {
  body = body || {}; const nl = s => String(s || '').replace(/\r\n?/g, '\n').trim();
  const blank = !nl(body.gl) && !nl(body.mapping) && !nl(body.report) && !nl(body.commentary);
  const inp = blank ? { gl: S.GL, mapping: S.MAPPING, report: S.REPORT, commentary: S.COMMENTARY, pulled_at: S.PULLED_AT } : body;
  const isSample = blank || (nl(inp.gl) === nl(S.GL) && nl(inp.mapping) === nl(S.MAPPING) && nl(inp.report) === nl(S.REPORT) && nl(inp.commentary) === nl(S.COMMENTARY));
  const warnings = [];

  // GL journal lines.
  const gr = splitCSV(inp.gl);
  if (gr.length < 2) return { error: 'Add the GL export: a CSV of journal lines with account, date, debit and credit columns.' };
  if (gr.length - 1 > MAX.gl) return { error: 'The GL export has more than ' + MAX.gl.toLocaleString('en-US') + ' lines. Export the report months only.' };
  const gc = columns(gr[0], { id: ['entry_id', 'journal_id', 'je', 'je_number', 'document_number', 'transaction_id', 'id', 'entry'], date: ['date', 'posting_date', 'gl_date', 'transaction_date', 'accounting_date', 'period_date'],
    posted: ['posted', 'posted_at', 'posted_on', 'created', 'created_at', 'entered', 'entry_date', 'date_created'], account: ['account', 'account_number', 'account_no', 'gl_account', 'acct', 'account_code'],
    name: ['account_name', 'account_description', 'name', 'description_account'], type: ['account_type', 'type', 'acct_type', 'category'], debit: ['debit', 'debits', 'dr', 'debit_amount'],
    credit: ['credit', 'credits', 'cr', 'credit_amount'], amount: ['amount', 'net_amount', 'net'], memo: ['memo', 'description', 'line_memo', 'narration'] });
  if (gc.account < 0 || gc.date < 0 || ((gc.debit < 0 || gc.credit < 0) && gc.amount < 0)) return { error: 'The GL export needs account, date, and debit and credit columns (or one signed "amount" column, debits positive).' };
  const accounts = new Map(), entries = [], badDates = [];
  gr.slice(1).forEach((r, i) => {
    const account = cell(r, gc.account).replace(/\s+/g, ''); if (!account) return;
    const date = cell(r, gc.date); if (!isDate(date)) { badDates.push(i + 2); return; }
    let dr = gc.debit >= 0 ? money(cell(r, gc.debit)) || 0 : 0, cr = gc.credit >= 0 ? money(cell(r, gc.credit)) || 0 : 0;
    if (gc.debit < 0) { const a = money(cell(r, gc.amount)) || 0; if (a >= 0) dr = a; else cr = -a; }
    if (dr < 0) { cr -= dr; dr = 0; } if (cr < 0) { dr -= cr; cr = 0; }
    const posted = cell(r, gc.posted); const type = cell(r, gc.type), name = cell(r, gc.name);
    if (!accounts.has(account)) accounts.set(account, { account, name, type });
    const a = accounts.get(account); if (!a.name && name) a.name = name; if (!a.type && type) a.type = type;
    entries.push({ row: i + 2, id: cell(r, gc.id) || 'row ' + (i + 2), date, posted: isDate(posted) ? posted : '', account, dr: round2(dr), cr: round2(cr), memo: cell(r, gc.memo) });
  });
  if (badDates.length) warnings.push(badDates.length + ' GL line' + (badDates.length > 1 ? 's have' : ' has') + ' no readable date (YYYY-MM-DD) and ' + (badDates.length > 1 ? 'were' : 'was') + ' skipped, first at row ' + badDates[0] + '.');
  if (!entries.length) return { error: 'No journal lines could be read from the GL export. Dates must look like 2026-11-30.' };

  // Mapping: account to report line.
  const mr = splitCSV(inp.mapping);
  if (mr.length < 2) return { error: 'Add the mapping: a CSV with an "account" column and a "report_line" column.' };
  const mc = columns(mr[0], { account: ['account', 'account_number', 'gl_account', 'acct', 'account_code'], name: ['account_name', 'name', 'description'], line: ['report_line', 'line', 'pl_line', 'rollup', 'mapping', 'fs_line', 'report_category'], type: ['account_type', 'type'] });
  if (mc.account < 0 || mc.line < 0) return { error: 'The mapping needs an "account" column and a "report_line" column.' };
  if (mr.length - 1 > MAX.mapping) return { error: 'The mapping has more than ' + MAX.mapping + ' accounts.' };
  const mapping = new Map(), twice = [];
  mr.slice(1).forEach(r => {
    const a = cell(r, mc.account).replace(/\s+/g, ''), line = cell(r, mc.line); if (!a || !line) return;
    if (mapping.has(a) && lineKey(mapping.get(a)) !== lineKey(line)) twice.push(a + ' (' + mapping.get(a) + ' and ' + line + ')');
    else mapping.set(a, line);
    if (!accounts.has(a)) accounts.set(a, { account: a, name: cell(r, mc.name), type: cell(r, mc.type) });
    const x = accounts.get(a); if (!x.name) x.name = cell(r, mc.name); if (!x.type && cell(r, mc.type)) x.type = cell(r, mc.type);
  });
  if (twice.length) warnings.push('The mapping sends ' + twice.length + ' account' + (twice.length > 1 ? 's' : '') + ' to two lines, so only the first counts: ' + twice.slice(0, 5).join(', ') + '.');
  // Which accounts are P&L accounts: by type when the GL gives one, otherwise by mapping or by number (4000 and up).
  for (const a of accounts.values()) {
    a.pl = a.type ? PL_TYPE.test(a.type) && !/receivable|payable|liabilit|asset|equity|bank/i.test(a.type) : mapping.has(a.account) || (/^\d+$/.test(a.account) && +a.account.slice(0, 1) >= 4);
    a.credit = a.type ? creditType(a.type) : /^[47]/.test(a.account) || /revenue|income|gain|sales/i.test(a.name || '');
  }

  // The report.
  const rr = splitCSV(inp.report);
  if (rr.length < 3) return { error: 'Add the report: a CSV with the line names in the first column and one column per month (and the budget, if any).' };
  if (rr.length - 1 > MAX.report) return { error: 'The report has more than ' + MAX.report + ' rows.' };
  const cols = [];
  rr[0].forEach((h, i) => { if (!i) return; const header = clean(h, 40), month = monthOf(header), budget = /budget|plan|forecast|target/i.test(header);
    if (month) cols.push({ i, key: 'c' + i, header, month, kind: budget ? 'budget' : 'actual' }); else if (header) warnings.push('Report column "' + header + '" has no month in its name, so it was not checked.'); });
  const actual = cols.filter(c => c.kind === 'actual').sort((a, b) => b.month.localeCompare(a.month));
  if (!actual.length) return { error: 'No report column names a month, like "Nov 2026" or "2026-11". Budget columns need a month too.' };
  if (new Set(actual.map(c => c.month)).size < actual.length) return { error: 'Two actual columns in the report name the same month.' };
  const current = actual[0], prior = actual[1] || null, budget = cols.find(c => c.kind === 'budget' && c.month === current.month) || null;
  if (prior) prior.role = 'prior'; current.role = 'current'; if (budget) budget.role = 'budget';
  const mappedLines = new Map(); for (const [a, l] of mapping) { const k = lineKey(l); if (!mappedLines.has(k)) mappedLines.set(k, { name: l, accounts: [] }); mappedLines.get(k).accounts.push(a); }
  const lines = []; let blankCells = 0;
  rr.slice(1).forEach((r, i) => {
    const name = clean(r[0], 80); if (!name) return; const key = lineKey(name);
    const values = {}; cols.forEach(c => { const v = money(r[c.i]); values[c.key] = v; if (v === null) blankCells++; });
    if (cols.every(c => values[c.key] === null)) return; // a heading row
    lines.push({ row: i + 2, name, key, values });
  });
  if (blankCells) warnings.push(blankCells + ' report cell' + (blankCells > 1 ? 's are' : ' is') + ' blank and read as not reported.');
  const unmatched = [];
  for (const [k, m] of mappedLines) { if (!lines.some(l => l.key === k)) unmatched.push(m.name); }
  if (unmatched.length) warnings.push('The mapping names ' + unmatched.length + ' line' + (unmatched.length > 1 ? 's' : '') + ' the report does not have, so their accounts count only in net income: ' + unmatched.slice(0, 6).join(', ') + '.');
  // Detail lines have mapped accounts; subtotals are recognized by name.
  let lastAllAbove = -1;
  lines.forEach((l, idx) => {
    const m = mappedLines.get(l.key);
    if (m) { l.kind = 'detail'; l.accounts = m.accounts; const types = m.accounts.map(a => accounts.get(a)); l.credit = types.some(t => t && t.pl && t.credit); }
    else if (SUBTOTAL_RE.test(l.key)) { l.kind = /^total\b/.test(l.key) ? 'total' : 'running'; }
    else { l.kind = 'detail'; l.accounts = []; l.credit = /revenue|income|sales|gain/.test(l.key) && !/expense|tax|cost/.test(l.key); l.unmapped = true; }
  });
  // Components of each subtotal: a "Total ..." row adds the detail rows since the previous subtotal; any other subtotal
  // (gross profit, operating income, net income) is the previous running subtotal plus everything since it, signed.
  let since = [];
  lines.forEach((l, idx) => {
    if (l.kind === 'detail') { since.push(idx); return; }
    if (l.kind === 'total') {
      const grp = since.filter(j => lines[j].kind === 'detail'); l.parts = grp.map(j => ({ idx: j, sign: 1 })); l.credit = grp.length ? lines[grp[0]].credit : false;
      if (!grp.length) l.kind = 'label'; since = since.filter(j => !grp.includes(j)); since.push(idx); return;
    }
    l.credit = true; l.parts = (lastAllAbove >= 0 ? [{ idx: lastAllAbove, sign: 1 }] : []).concat(since.map(j => ({ idx: j, sign: lines[j].credit ? 1 : -1 })));
    lastAllAbove = idx; since = [];
  });
  const lastRunning = lastAllAbove;
  if (lastRunning >= 0 && /net (income|loss|profit|earnings)/.test(lines[lastRunning].key)) lines[lastRunning].isNet = true;
  lines.filter(l => l.unmapped).forEach(l => warnings.push('No account in the mapping points to "' + l.name + '", so it cannot be rebuilt from the GL.'));

  const pulledAt = isDate(inp.pulled_at) ? inp.pulled_at : isSample ? S.PULLED_AT : '';
  if (!pulledAt) warnings.push('No report pull date was given, so every posted entry counts. Set it to find entries posted after the report was pulled.');
  const sentences = sentencesOf(inp.commentary);
  return { ctx: { entries, accounts, mapping, lines, cols, current, prior, budget, pulledAt, sentences, isSample, warnings } };
}

const fmt = v => v == null || !isFinite(v) ? 'n/a' : (v < 0 ? '-$' : '$') + Math.abs(Math.round(v)).toLocaleString('en-US');
const acctLabel = (ctx, a) => { const x = ctx.accounts.get(a); return a + (x && x.name ? ' ' + x.name : ''); };
const colLabel = c => c.kind === 'budget' ? 'the ' + monthLabel(c.month) + ' budget' : monthLabel(c.month);
const inMonth = (e, m) => e.date.slice(0, 7) === m;
const counted = (ctx, e) => !ctx.pulledAt || !e.posted || e.posted <= ctx.pulledAt;
// An account's activity in a month, in the direction of a line (credit-normal lines count credits as positive).
function activity(ctx, acct, month, credit, opts) {
  let v = 0; for (const e of ctx.entries) if (e.account === acct && inMonth(e, month) && (opts && opts.all ? true : counted(ctx, e))) v += credit ? e.cr - e.dr : e.dr - e.cr; return round2(v);
}

// Rebuilds every report cell from the GL and finds the cause of each difference. Independent of the commentary.
function rebuild(ctx) {
  if (ctx._rb) return ctx._rb;
  const { lines, cols } = ctx, plAccts = [...ctx.accounts.values()].filter(a => a.pl);
  const unmappedAccts = plAccts.filter(a => !ctx.mapping.has(a.account) || !lines.some(l => l.kind === 'detail' && (l.accounts || []).includes(a.account)));
  const cellv = {}; // cellv[colKey][idx] = { reported, books, formula }
  for (const c of cols) {
    const R = {}; cellv[c.key] = R;
    lines.forEach((l, idx) => {
      const rep = l.values[c.key]; let books = null, formula = null;
      if (l.kind === 'detail') books = c.kind === 'actual' ? (l.accounts.length ? round2(l.accounts.reduce((s, a) => s + activity(ctx, a, c.month, l.credit), 0)) : null) : rep;
      else if (l.parts) {
        const sum = side => { let s = 0; for (const p of l.parts) { const v = R[p.idx][side]; if (v == null) return null; s += p.sign * v; } return round2(s); };
        formula = sum('reported'); books = sum('books');
        if (books != null && l.isNet && c.kind === 'actual') books = round2(plAccts.reduce((s, a) => s + activity(ctx, a.account, c.month, true), 0));
      }
      R[idx] = { reported: rep, books, formula, foot: formula != null && rep != null ? round2(rep - formula) : 0 };
    });
  }
  const diff = (c, idx) => { const x = cellv[c.key][idx]; return x.reported == null || x.books == null ? 0 : round2(x.reported - x.books); };

  // Root causes, one group each.
  const groups = []; const usedCells = new Set(); const mark = (c, idx) => usedCells.add(c.key + ':' + idx);
  for (const c of cols) {
    const R = cellv[c.key];
    // A total that does not add up in the report itself.
    lines.forEach((l, idx) => { const x = R[idx]; if (!l.parts || Math.abs(x.foot) <= TOL) return;
      const carried = lines.map((m, j) => j).filter(j => j > idx && lines[j].parts && reaches(lines, j, idx) && Math.abs(diff(c, j)) > TOL).map(j => lines[j].name);
      groups.push({ type: 'does not add up', col: c.key, lines: [l.name], amount: x.foot,
        text: colLabel(c) + ': ' + l.name + ' shows ' + fmt(x.reported) + ', but its parts add up to ' + fmt(x.formula) + ' (' + fmt(Math.abs(x.foot)) + (x.foot > 0 ? ' more' : ' less') + ').' + (carried.length ? ' ' + listText(carried) + ' carr' + (carried.length > 1 ? 'y' : 'ies') + ' the same error.' : ''),
        fix: 'Correct the total to ' + fmt(x.formula) + '.', cells: [{ col: c.key, idx }] }); mark(c, idx); });
    if (c.kind !== 'actual') continue;
    const breaks = lines.map((l, idx) => ({ l, idx, d: diff(c, idx) })).filter(b => b.l.kind === 'detail' && Math.abs(b.d) > TOL);
    const done = new Set();
    // An amount counted on one line in the report and another in the books: the two differences cancel.
    for (const a of breaks) for (const b of breaks) {
      if (done.has(a.idx) || done.has(b.idx) || a.idx >= b.idx) continue;
      const sa = a.l.credit ? 1 : -1, sb = b.l.credit ? 1 : -1; if (Math.abs(sa * a.d + sb * b.d) > TOL) continue;
      const amt = Math.abs(a.d), into = a.d > 0 ? a : b, outOf = a.d > 0 ? b : a; // the report line that is too high received it
      const acct = (outOf.l.accounts || []).find(x => Math.abs(Math.abs(activity(ctx, x, c.month, outOf.l.credit)) - amt) <= TOL);
      const ents = acct ? entriesFor(ctx, [acct], c.month) : [];
      groups.push({ type: acct ? 'on the wrong line' : 'moved between lines', col: c.key, lines: [outOf.l.name, into.l.name], amount: amt, account: acct || null,
        text: colLabel(c) + ': ' + (acct ? acctLabel(ctx, acct) + ' (' + fmt(amt) + ') belongs in ' + outOf.l.name + ' under the mapping, but the report counts it in ' + into.l.name + '.' : fmt(amt) + ' sits in ' + into.l.name + ' in the report and in ' + outOf.l.name + ' in the books.') + ' The two differences cancel, so the totals below them still tie.',
        fix: acct ? 'Move ' + acct + ' back to ' + outOf.l.name + ', or change the mapping if the report is right.' : 'Find which accounts moved and correct the report or the mapping.', entries: ents, cells: [{ col: c.key, idx: a.idx }, { col: c.key, idx: b.idx }] });
      done.add(a.idx); done.add(b.idx); mark(c, a.idx); mark(c, b.idx);
    }
    for (const b of breaks) {
      if (done.has(b.idx)) continue; const rep = cellv[c.key][b.idx].reported, books = cellv[c.key][b.idx].books; let g = null;
      if (b.l.unmapped) g = { type: 'no accounts mapped', text: colLabel(c) + ': no account maps to ' + b.l.name + ', so its ' + fmt(rep) + ' cannot be traced to the GL.', fix: 'Add its accounts to the mapping.' };
      const um = !g && unmappedAccts.find(a => Math.abs(activity(ctx, a.account, c.month, b.l.credit) - b.d) <= TOL && Math.abs(b.d) > TOL);
      if (um) g = { type: 'missing from the mapping', account: um.account, text: colLabel(c) + ': ' + b.l.name + ' is ' + fmt(Math.abs(b.d)) + (b.d > 0 ? ' higher' : ' lower') + ' in the report, which is exactly the activity on ' + acctLabel(ctx, um.account) + '. That account is not in the mapping, so the report includes it and the mapping cannot.', fix: 'Add ' + um.account + ' to the mapping as ' + b.l.name + '.', entries: entriesFor(ctx, [um.account], c.month) };
      if (!g && transposed(rep, books)) g = { type: 'transposed digits', text: colLabel(c) + ': ' + b.l.name + ' shows ' + fmt(rep) + '; the GL gives ' + fmt(books) + '. Two digits look swapped (the difference, ' + fmt(Math.abs(b.d)) + ', divides by 9).', fix: 'Correct the cell to ' + fmt(books) + '.' };
      if (!g) { const e = entryMatch(ctx, b.l.accounts || [], c.month, Math.abs(b.d)); if (e) g = { type: 'one entry', text: colLabel(c) + ': ' + b.l.name + ' is ' + fmt(Math.abs(b.d)) + (b.d > 0 ? ' higher' : ' lower') + ' in the report, the same amount as entry ' + e.id + ' (' + e.memo + ', dated ' + e.date + ')' + (inMonth(e, c.month) ? '. The report may have ' + (b.d > 0 ? 'counted it twice.' : 'missed it.') : ', which falls outside the month. The report may have counted it in the wrong month.'), fix: 'Check entry ' + e.id + '.', entries: [e] }; }
      if (!g) g = { type: 'not explained', text: colLabel(c) + ': ' + b.l.name + ' shows ' + fmt(rep) + '; the GL gives ' + fmt(books) + ' (' + fmt(Math.abs(b.d)) + (b.d > 0 ? ' higher' : ' lower') + ' in the report). No single account or entry accounts for it.', fix: 'Compare the report\'s source for this line with the accounts listed.', entries: [] };
      groups.push(Object.assign({ col: c.key, lines: [b.l.name], amount: Math.abs(b.d), cells: [{ col: c.key, idx: b.idx }] }, g)); mark(c, b.idx);
    }
    // Accounts that are not in the mapping and did not explain a line: still show them.
    for (const a of unmappedAccts) { const v = activity(ctx, a.account, c.month, true); if (Math.abs(v) <= TOL || groups.some(g => g.account === a.account && g.col === c.key)) continue;
      groups.push({ type: 'missing from the mapping', col: c.key, lines: [], amount: Math.abs(v), account: a.account, text: colLabel(c) + ': ' + acctLabel(ctx, a.account) + ' had ' + fmt(Math.abs(v)) + ' of activity and is not in the mapping, so no report line can be traced to it. It still counts in net income from the GL.', fix: 'Add ' + a.account + ' to the mapping.', entries: entriesFor(ctx, [a.account], c.month), cells: [] }); }
  }
  groups.forEach((g, i) => { g.id = i + 1; g.period = colLabel(cols.find(c => c.key === g.col)); });
  // Subtotal differences that flow from the causes above, with what each cause adds to them.
  const flows = [];
  for (const c of cols) lines.forEach((l, idx) => { if (!l.parts) return; const d = diff(c, idx); if (Math.abs(d) <= TOL || usedCells.has(c.key + ':' + idx)) return;
    const from = groups.filter(g => g.col === c.key && !(l.isNet && g.type === 'missing from the mapping')).filter(g => {
      const contrib = g.type === 'does not add up' ? g.cells.reduce((s, x) => s + reachSign(lines, idx, x.idx) * cellv[c.key][x.idx].foot, 0) : g.cells.reduce((s, x) => s + reachSign(lines, idx, x.idx) * diff(c, x.idx), 0);
      return Math.abs(contrib) > TOL; }).map(g => g.id);
    flows.push({ col: c.key, idx, line: l.name, diff: d, from }); });

  // Entries dated in a reported month but posted after the report was pulled.
  const late = [];
  if (ctx.pulledAt) { const months = cols.filter(c => c.kind === 'actual').map(c => c.month); const byId = new Map();
    ctx.entries.filter(e => e.posted && e.posted > ctx.pulledAt && months.includes(e.date.slice(0, 7))).forEach(e => { if (!byId.has(e.id)) byId.set(e.id, []); byId.get(e.id).push(e); });
    for (const [id, es] of byId) { const pl = es.filter(e => (ctx.accounts.get(e.account) || {}).pl); if (!pl.length) continue;
      const effect = pl.map(e => { const l = lines.find(x => x.kind === 'detail' && (x.accounts || []).includes(e.account)); const v = l ? (l.credit ? e.cr - e.dr : e.dr - e.cr) : e.cr - e.dr; return { account: e.account, line: l ? l.name : null, amount: round2(v) }; });
      const ni = round2(pl.reduce((s, e) => s + e.cr - e.dr, 0)), first = es[0];
      late.push({ id, date: first.date, posted: first.posted, memo: first.memo, effect, net_income: ni,
        text: id + ' (' + first.memo + ') is dated ' + first.date + ' but was posted ' + first.posted + ', after the report was pulled on ' + ctx.pulledAt + '. ' + effect.map(x => (x.line || acctLabel(ctx, x.account)) + ' would be ' + fmt(Math.abs(x.amount)) + (x.amount > 0 ? ' higher' : ' lower')).join('; ') + ', and net income ' + fmt(Math.abs(ni)) + (ni > 0 ? ' higher.' : ' lower.') }); } }
  // Journal entries whose debits and credits do not match.
  const sums = new Map(); ctx.entries.forEach(e => { const s = sums.get(e.id) || { dr: 0, cr: 0 }; s.dr += e.dr; s.cr += e.cr; sums.set(e.id, s); });
  const unbalanced = [...sums].filter(([, s]) => Math.abs(s.dr - s.cr) > 0.01).map(([id, s]) => id + ' (' + fmt(s.dr) + ' debits, ' + fmt(s.cr) + ' credits)');

  // The check most people run: does revenue and net income match the GL?
  const cur = ctx.current, revIdx = lines.findIndex(l => l.kind === 'total' && /revenue|sales/.test(l.key)), revI = revIdx >= 0 ? revIdx : lines.findIndex(l => l.kind === 'detail' && l.credit), netI = lines.findIndex(l => l.isNet);
  const tie = i => i < 0 ? null : { line: lines[i].name, reported: cellv[cur.key][i].reported, books: cellv[cur.key][i].books, ties: Math.abs(diff(cur, i)) <= TOL };
  const topline = { revenue: tie(revI), net_income: tie(netI) }; topline.passes = !!(topline.revenue && topline.revenue.ties && topline.net_income && topline.net_income.ties);
  const actualCells = cols.filter(c => c.kind === 'actual').reduce((s, c) => s + lines.filter((l, i) => cellv[c.key][i].books != null && cellv[c.key][i].reported != null).length, 0);
  const tiedCells = cols.filter(c => c.kind === 'actual').reduce((s, c) => s + lines.filter((l, i) => cellv[c.key][i].books != null && cellv[c.key][i].reported != null && Math.abs(diff(c, i)) <= TOL).length, 0);
  ctx._rb = { cellv, diff, groups, flows, late, unbalanced, unmappedAccts: unmappedAccts.map(a => a.account), topline, actualCells, tiedCells };
  return ctx._rb;
}
// Does subtotal j include line i, directly or through another subtotal?
function reaches(lines, j, i) { const l = lines[j]; if (!l.parts) return false; return l.parts.some(p => p.idx === i || reaches(lines, p.idx, i)); }
// The sign with which line i enters subtotal j (0 if it does not).
function reachSign(lines, j, i) { const l = lines[j]; if (!l.parts) return 0; let s = 0; for (const p of l.parts) s += p.idx === i ? p.sign : p.sign * reachSign(lines, p.idx, i); return s; }
function listText(a) { return a.length <= 1 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]; }
function transposed(a, b) { if (a == null || b == null) return false; const x = String(Math.round(Math.abs(a))), y = String(Math.round(Math.abs(b))); if (x.length !== y.length || x === y) return false;
  const d = []; for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) d.push(i); return d.length === 2 && d[1] === d[0] + 1 && x[d[0]] === y[d[1]] && x[d[1]] === y[d[0]]; }
function entriesFor(ctx, accts, month) { return ctx.entries.filter(e => accts.includes(e.account) && inMonth(e, month) && counted(ctx, e)).slice(0, 12).map(e => ({ id: e.id, date: e.date, posted: e.posted, account: e.account, amount: round2(e.dr || e.cr), side: e.dr ? 'debit' : 'credit', memo: e.memo })); }
function entryMatch(ctx, accts, month, amt) {
  const start = Date.parse(month + '-01'), end = Date.parse(month + '-01'); const nextM = new Date(end); nextM.setUTCMonth(nextM.getUTCMonth() + 1);
  const near = e => { const t = Date.parse(e.date); return inMonth(e, month) || (t >= start - 5 * 864e5 && t < nextM.getTime() + 5 * 864e5); };
  const e = ctx.entries.find(e => accts.includes(e.account) && near(e) && Math.abs((e.dr || e.cr) - amt) <= TOL);
  return e ? { id: e.id, date: e.date, posted: e.posted, account: e.account, amount: round2(e.dr || e.cr), side: e.dr ? 'debit' : 'credit', memo: e.memo } : null;
}

// ---- Commentary claims ----
const KINDS = { value: '$', change_abs: '$', vs_budget_abs: '$', change_pct: '%', vs_budget_pct: '%', share: '%', share_change: 'pts' };
const UP = /\b(up|rose|rise|rising|grew|grow|growing|increase[sd]?|expanded|expand|higher|gain(ed)?|climbed|jumped|improved|ahead)\b/i, DOWN = /\b(down|fell|fall|declined?|decrease[sd]?|lower|dropped|contracted|shrank|slipped|narrowed|compressed)\b/i;
const OVER = /\b(over|above|exceed(ed|s)?|ahead of|more than)\b/i, UNDER = /\b(under|below|less than|short of|favorable to)\b/i;
function findLine(ctx, name) {
  const k = lineKey(name); if (!k) return -1; let i = ctx.lines.findIndex(l => l.key === k); if (i >= 0) return i;
  for (const [canon, al] of Object.entries(ALIASES)) if (canon === k || al.includes(k)) { i = ctx.lines.findIndex(l => l.key === canon || (ALIASES[canon] || []).includes(l.key)); if (i >= 0) return i; }
  return -1;
}
const revenueIdx = ctx => { const i = ctx.lines.findIndex(l => l.kind === 'total' && /revenue|sales/.test(l.key)); return i >= 0 ? i : ctx.lines.findIndex(l => /revenue|sales/.test(l.key)); };
function colFor(ctx, p) { return p === 'prior' ? ctx.prior : p === 'budget' ? ctx.budget : ctx.current; }
// What a claim's figure is, computed from the report's own cells and from the books (GL for actuals, the budget's own
// lines for the budget). Returns null when the report lacks a column the claim needs.
function figure(ctx, claim, side) {
  const rb = rebuild(ctx), v = (idx, col) => { if (!col) return null; const x = rb.cellv[col.key][idx]; return side === 'report' ? x.reported : x.books; };
  const L = claim.idx, O = claim.of_idx, cur = ctx.current, pr = ctx.prior, bu = ctx.budget, pct = (a, b) => a == null || b == null || !b ? null : (a - b) / Math.abs(b) * 100;
  switch (claim.kind) {
    case 'value': return v(L, colFor(ctx, claim.period));
    case 'change_abs': return v(L, cur) == null || v(L, pr) == null ? null : v(L, cur) - v(L, pr);
    case 'change_pct': return pct(v(L, cur), v(L, pr));
    case 'vs_budget_abs': return v(L, cur) == null || v(L, bu) == null ? null : v(L, cur) - v(L, bu);
    case 'vs_budget_pct': return pct(v(L, cur), v(L, bu));
    case 'share': { const c = colFor(ctx, claim.period), a = v(L, c), b = v(O, c); return a == null || !b ? null : a / b * 100; }
    case 'share_change': { const s = c => { const a = v(L, c), b = v(O, c); return a == null || !b ? null : a / b * 100; }; const a = s(cur), b = s(pr); return a == null || b == null ? null : a - b; }
  }
  return null;
}
// Shows a computed figure the way the claim was written: "$2.47M", "70.3%", "down 1.2 points".
function shown(claim, v) {
  if (v == null || !isFinite(v)) return 'n/a'; const p = claim.parsed, dir = ['change_abs', 'change_pct', 'share_change'].includes(claim.kind) ? (v >= 0 ? 'up ' : 'down ') : /vs_budget/.test(claim.kind) ? '' : '';
  const tail = /vs_budget/.test(claim.kind) ? (v >= 0 ? ' over' : ' under') : '', a = dir || tail ? Math.abs(v) : v;
  let s;
  if (p.unit === '$') { const sc = p.scale >= 1e6 ? 1e6 : p.scale >= 1e3 ? 1e3 : 1, suf = sc === 1e6 ? 'M' : sc === 1e3 ? 'K' : ''; s = (a < 0 ? '-$' : '$') + (Math.abs(a) / sc).toLocaleString('en-US', { minimumFractionDigits: sc === 1 ? 0 : p.dec, maximumFractionDigits: sc === 1 ? 0 : p.dec }) + suf; }
  else s = a.toFixed(Math.max(1, p.dec)) + (p.unit === '%' ? '%' : ' points');
  return dir + s + tail;
}
// Checks the model's reading of the commentary and computes every claim's figure in code.
function evalClaims(ctx, plan) {
  plan = plan || {}; const rb = rebuild(ctx); const out = [], rejected = [], notCheckable = [];
  const S_ = n => ctx.sentences.find(s => s.n === n);
  (Array.isArray(plan.claims) ? plan.claims : []).slice(0, 80).forEach(raw => {
    const c = { sentence: parseInt(raw && raw.sentence, 10), line: clean(raw && raw.line, 80), kind: clean(raw && raw.kind, 20).toLowerCase(), stated: clean(raw && raw.stated, 40), direction: clean(raw && raw.direction, 10).toLowerCase(), period: clean(raw && raw.period, 10).toLowerCase() || 'current', of: clean(raw && raw.of, 80) };
    const what = 'Sentence ' + (c.sentence || '?') + ': ' + (c.stated || '(no figure)') + ' as ' + (c.kind || '?') + ' of ' + (c.line || '?'); const rej = why => rejected.push({ what, why });
    const s = S_(c.sentence); if (!s) return rej('Sentence ' + raw.sentence + ' is not in the commentary.');
    if (!KINDS[c.kind]) return rej('"' + c.kind + '" is not a kind of claim the checks know.');
    c.parsed = parseStated(c.stated); if (!c.parsed) return rej('No figure in "' + c.stated + '".');
    if (!s.numbers.some(t => normTok(t) === normTok(c.stated) || normTok(c.stated).startsWith(normTok(t)) && normTok(t).length >= normTok(c.stated).length - 3)) return rej('"' + c.stated + '" is not written in sentence ' + c.sentence + '.');
    const need = KINDS[c.kind]; if (c.parsed.unit !== need && !(need === 'pts' && c.parsed.unit === '%')) return rej('A ' + c.kind.replace(/_/g, ' ') + ' claim needs a figure in ' + (need === '$' ? 'dollars' : need === '%' ? 'percent' : 'points') + '; "' + c.stated + '" is not.');
    c.idx = findLine(ctx, c.line); if (c.idx < 0) return rej('"' + c.line + '" is not a line in the report.');
    c.line = ctx.lines[c.idx].name;
    if (/share/.test(c.kind)) { c.of_idx = c.of ? findLine(ctx, c.of) : revenueIdx(ctx); if (c.of_idx < 0) return rej('"' + (c.of || 'revenue') + '" is not a line in the report.'); c.of = ctx.lines[c.of_idx].name; }
    if (!['current', 'prior', 'budget'].includes(c.period)) return rej('Period must be current, prior or budget.');
    if (/change/.test(c.kind) && !ctx.prior) return rej('The report has no prior month, so a change cannot be checked.');
    if (/vs_budget/.test(c.kind) && !ctx.budget) return rej('The report has no budget column for ' + monthLabel(ctx.current.month) + '.');
    if (c.period === 'budget' && !ctx.budget) return rej('The report has no budget column.'); if (c.period === 'prior' && !ctx.prior) return rej('The report has no prior month.');
    const signed = /change|vs_budget/.test(c.kind);
    if (signed) {
      const words = /vs_budget/.test(c.kind) ? { pos: OVER, neg: UNDER, p: 'over', n: 'under' } : { pos: UP, neg: DOWN, p: 'up', n: 'down' };
      if (c.direction !== words.p && c.direction !== words.n) return rej('Give the direction: "' + words.p + '" or "' + words.n + '".');
      if (!(c.direction === words.p ? words.pos : words.neg).test(s.text)) return rej('Sentence ' + c.sentence + ' does not say "' + c.direction + '" in any form.');
    }
    if (out.some(o => o.sentence === c.sentence && o.idx === c.idx && o.kind === c.kind && o.period === c.period && o.stated === c.stated)) return rej('Duplicate claim.');
    const statedV = signed && (c.direction === 'down' || c.direction === 'under') ? -c.parsed.value : c.parsed.value;
    const books = figure(ctx, c, 'books'), report = figure(ctx, c, 'report');
    const ok = v => v != null && Math.abs(v - statedV) <= c.parsed.tol;
    c.value = statedV; c.books = books; c.report = report; c.books_shown = shown(c, books); c.report_shown = shown(c, report);
    c.verdict = books == null ? 'cannot check' : ok(books) ? 'ties' : ok(report) ? 'report only' : 'wrong';
    // Which causes touch this claim: any group on a cell the claim reads, directly or through a subtotal.
    const reads = [c.idx].concat(c.of_idx != null ? [c.of_idx] : []), colsRead = c.kind === 'value' || c.kind === 'share' ? [colFor(ctx, c.period)] : /change/.test(c.kind) ? [ctx.current, ctx.prior] : [ctx.current, ctx.budget];
    c.because = c.verdict === 'ties' ? [] : rb.groups.filter(g => colsRead.some(col => col && col.key === g.col) && g.cells.some(x => reads.some(r => r === x.idx || reaches(ctx.lines, r, x.idx)))).map(g => g.id);
    c.text = s.text;
    c.why = c.verdict === 'ties' ? 'Matches the books' + (c.report != null && !ok(report) ? ' (the report\'s own cells give ' + c.report_shown + ')' : '') + '.'
      : c.verdict === 'report only' ? 'Matches the report, but the books give ' + c.books_shown + '.'
      : c.verdict === 'wrong' ? 'The books give ' + c.books_shown + ' and the report ' + c.report_shown + '.' : 'The report has no figure for this.';
    delete c.parsed.scale; out.push(c);
  });
  (Array.isArray(plan.not_checkable) ? plan.not_checkable : []).slice(0, 40).forEach(x => { const n = parseInt(x && x.sentence, 10), s = S_(n); if (!s) return rejected.push({ what: 'Not checkable: sentence ' + (x && x.sentence), why: 'That sentence is not in the commentary.' });
    if (!notCheckable.some(y => y.sentence === n)) notCheckable.push({ sentence: n, text: s.text, reason: clean(x.reason, 200) || 'Not a figure the P&L can confirm.' }); });
  // Numbers in the commentary that no claim checks and no sentence marked as not checkable explains.
  const unread = [];
  ctx.sentences.forEach(s => { if (notCheckable.some(x => x.sentence === s.n)) return; s.numbers.forEach(t => { if (!out.some(c => c.sentence === s.n && (normTok(c.stated) === normTok(t) || normTok(c.stated).startsWith(normTok(t))))) unread.push({ sentence: s.n, number: t, text: s.text }); }); });
  out.forEach(c => { delete c.idx; delete c.of_idx; });
  return { claims: out, rejected, not_checkable: notCheckable, unread };
}

// Reads the commentary with simple patterns: one figure per sentence, the line named in it, and the kind from the
// words around the figure. Sentences with more than one figure are left unread, so they show up as not checked.
function keywordReading(ctx) {
  const claims = [], nc = [];
  const names = []; ctx.lines.forEach(l => { names.push([l.key, l.name]); for (const [canon, al] of Object.entries(ALIASES)) if (canon === l.key) al.forEach(a => names.push([a, l.name])); });
  names.sort((a, b) => b[0].length - a[0].length);
  ctx.sentences.forEach(s => {
    if (/\b(expect|forecast|will|plan to|outlook|guidance|project(ed)?)\b/i.test(s.text)) { if (s.numbers.length) nc.push({ sentence: s.n, reason: 'Looks like a forecast.' }); return; }
    if (s.numbers.length !== 1) return;
    const k = ' ' + lineKey(s.text) + ' '; const hit = names.find(([a]) => k.includes(' ' + a + ' ')); if (!hit) return;
    const tok = s.numbers[0], p = parseStated(tok); if (!p) return; let kind = null, direction;
    if (p.unit === '%' && /\bof (total )?revenue\b|\bmargin\b/i.test(s.text)) kind = 'share';
    else if (p.unit === '%' && (UP.test(s.text) || DOWN.test(s.text))) { kind = 'change_pct'; direction = UP.test(s.text) ? 'up' : 'down'; }
    else if (p.unit === '$' && /budget/i.test(s.text) && (OVER.test(s.text) || UNDER.test(s.text))) { kind = 'vs_budget_abs'; direction = OVER.test(s.text) ? 'over' : 'under'; }
    else if (p.unit === '$' && !UP.test(s.text) && !DOWN.test(s.text)) kind = 'value';
    if (!kind) return; const line = /\bmargin\b/i.test(s.text) && kind === 'share' && /gross/i.test(s.text) ? (ctx.lines.find(l => /gross/.test(l.key)) || { name: hit[1] }).name : hit[1];
    claims.push(Object.assign({ sentence: s.n, line, kind, stated: tok }, direction ? { direction } : {}));
  });
  return { claims, not_checkable: nc };
}

// The full result. The plan is a reading of the commentary (from the agent, the stored sample reading, or patterns).
function build(ctx, plan, source) {
  plan = plan || {}; const rb = rebuild(ctx), ev = evalClaims(ctx, plan), cols = ctx.cols;
  const table = ctx.lines.map((l, idx) => ({ line: l.name, kind: l.kind, accounts: l.accounts || [], cells: Object.fromEntries(cols.map(c => { const x = rb.cellv[c.key][idx]; return [c.key, { reported: x.reported, books: x.books, diff: x.reported == null || x.books == null ? null : round2(x.reported - x.books), foot: x.foot }]; })) }));
  // Questions for the controller: one per cause, one per late entry, then the agent's.
  const questions = rb.groups.map(g => ({ from: 'check', ref: 'cause ' + g.id, question: g.text + ' ' + g.fix }))
    .concat(rb.late.map(l => ({ from: 'late', ref: l.id, question: l.text + ' Should the report include it?' })))
    .concat(ev.unread.length ? [{ from: 'unread', ref: 'commentary', question: 'These figures in the commentary were not checked: ' + ev.unread.map(u => u.number + ' (sentence ' + u.sentence + ')').join(', ') + '.' }] : [])
    .concat((Array.isArray(plan.questions) ? plan.questions : []).slice(0, 12).map(q => ({ from: 'agent', ref: q && q.sentence ? 'sentence ' + parseInt(q.sentence, 10) : 'agent', question: clean(q && q.question, 300) })).filter(q => q.question));
  const n = { claims: ev.claims.length, ties: ev.claims.filter(c => c.verdict === 'ties').length, report_only: ev.claims.filter(c => c.verdict === 'report only').length, wrong: ev.claims.filter(c => c.verdict === 'wrong').length };
  // The demo hook: a commentary figure that the books contradict, margins first (they hide the most), then budget
  // comparisons, then the rest; within a kind, the furthest from the books.
  const RANK = ['share', 'share_change', 'vs_budget_abs', 'vs_budget_pct', 'change_pct', 'change_abs', 'value'];
  const off = ev.claims.filter(c => c.verdict !== 'ties' && c.books != null).sort((a, b) => RANK.indexOf(a.kind) - RANK.indexOf(b.kind) || score(b) - score(a));
  const main = off[0] || null, chg = main && main.kind === 'share' ? off.find(c => c.kind === 'share_change' && c.line === main.line) : null;
  const hook = main ? { sentence: main.sentence, line: main.line, kind: main.kind, text: main.text, reported: (main.direction ? main.direction + ' ' : '') + main.stated, books: main.books_shown,
    change: chg ? { reported: chg.direction + ' ' + chg.stated, books: chg.books_shown } : null, because: main.because } : null;
  return {
    source, note: source === 'rules' ? 'The commentary was read with simple patterns: one figure per sentence. A model key reads all of it.' : source === 'sample' ? 'No model key is set, so the sample commentary uses a stored reading. The checks and every number still run in code.' : '',
    company_period: monthLabel(ctx.current.month), pulled_at: ctx.pulledAt,
    columns: cols.map(c => ({ key: c.key, header: c.header, kind: c.kind, role: c.role || null, month: c.month })),
    table, causes: rb.groups, flows: rb.flows, late: rb.late, unbalanced: rb.unbalanced, topline: rb.topline,
    claims: ev.claims, not_checkable: ev.not_checkable, unread: ev.unread, rejected: ev.rejected, questions, hook,
    agent_summary: clean(plan.summary, 300),
    counts: { cells: rb.actualCells, tied: rb.tiedCells, causes: rb.groups.length, late: rb.late.length, claims: n.claims, ties: n.ties, report_only: n.report_only, wrong: n.wrong, not_checkable: ev.not_checkable.length, unread: ev.unread.length, numbers: ctx.sentences.reduce((s, x) => s + x.numbers.length, 0) },
    warnings: ctx.warnings.concat(rb.unbalanced.length ? ['Journal entries whose debits and credits do not match: ' + rb.unbalanced.slice(0, 5).join(', ') + '.'] : []),
  };
}
function score(c) { const d = Math.abs((c.books || 0) - c.value); return c.parsed.unit === '$' ? d / Math.max(Math.abs(c.value), 1) * 100 : d * (c.kind === 'share' ? 3 : 1); }

function base(ctx) { return ctx.isSample ? build(ctx, S.READING, 'sample') : build(ctx, keywordReading(ctx), 'rules'); }

const q = v => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
function causesCSV(r) { return ['cause,period,type,lines,amount,account,explanation,fix'].concat(r.causes.map(g => [g.id, g.period, g.type, g.lines.join(' / '), Math.round(g.amount), g.account || '', g.text, g.fix].map(q).join(','))).join('\n') + '\n'; }
function claimsCSV(r) { return ['sentence,line,kind,stated,books,report,verdict,causes,text'].concat(r.claims.map(c => [c.sentence, c.line, c.kind, (c.direction ? c.direction + ' ' : '') + c.stated, c.books_shown, c.report_shown, c.verdict, c.because.join(' '), c.text].map(q).join(','))).join('\n') + '\n'; }
function tieoutCSV(r) { const cs = r.columns; return ['line,' + cs.map(c => q(c.header + ' reported') + ',' + q(c.header + (c.kind === 'budget' ? ' adds up to' : ' from GL'))).join(',')].concat(r.table.map(t => q(t.line) + ',' + cs.map(c => { const x = t.cells[c.key]; return (x.reported == null ? '' : x.reported) + ',' + (x.books == null ? '' : x.books); }).join(','))).join('\n') + '\n'; }

module.exports = { prepare, rebuild, evalClaims, keywordReading, build, base, parseStated, numbersIn, sentencesOf, monthOf, money, transposed, findLine, causesCSV, claimsCSV, tieoutCSV, fmt, monthLabel };
