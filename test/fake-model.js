'use strict';
// Scripted stand-in for an OpenAI-compatible chat API, for tests. Not a real model.
// It reads the overview, the report and the commentary, looks up an account, checks a reading that adds a figure the
// sentence does not contain, a line the report does not have and a direction the sentence does not state, then
// submits that reading. The server must drop all three and keep the rest.
const S = require('../lib/sample');
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const plan = Object.assign({}, S.READING, {
  claims: S.READING.claims.concat([
    { sentence: 2, line: 'Subscription revenue', kind: 'value', stated: '$3.62M' },
    { sentence: 7, line: 'Marketing', kind: 'share', stated: '21%' },
    { sentence: 6, line: 'General and administrative', kind: 'change_pct', stated: '4.5%', direction: 'down' },
  ]),
});
const steps = [[call('a1', 'get_overview', {}), call('a2', 'get_report', {}), call('a3', 'get_commentary', {})], [call('a4', 'lookup', { accounts: ['5155', '7150'] })], [call('a5', 'check_plan', plan)], [call('a6', 'submit_plan', plan)]];
function fetchImpl() {
  return async (url, o) => {
    const m = JSON.parse(o.body), nt = m.messages.filter(x => x.role === 'assistant').length;
    return { ok: true, json: async () => ({ choices: [{ message: { role: 'assistant', content: null, tool_calls: steps[Math.min(nt, steps.length - 1)] } }], usage: { prompt_tokens: 50, completion_tokens: 20 } }) };
  };
}
module.exports = { fetchImpl, plan };
