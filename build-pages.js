'use strict';
// Builds docs/ (the Worker's static assets): the page with the checks bundled in, so it runs them in the browser
// and calls /api/agent for the agent. Also writes the demo files from lib/sample.js so they never drift.
const fs = require('fs'), path = require('path');
const rd = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
const wrap = (name, src, req) => 'const ' + name + '=(function(){const module={exports:{}};const exports=module.exports;' + (req || '') + src + '\n;return module.exports})();\n';
const bundle = wrap('SAMPLE', rd('lib/sample.js')) + wrap('DOMAIN', rd('lib/domain.js'), 'const require=function(){return SAMPLE};');
let html = rd('public/index.html'); if (!html.includes('/*BUNDLE*/')) throw new Error('marker missing');
html = html.replace('/*BUNDLE*/', () => bundle);
fs.mkdirSync(path.join(__dirname, 'docs'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'docs/index.html'), html);
const cf = path.join(__dirname, 'docs/config.js');
if (!fs.existsSync(cf)) fs.writeFileSync(cf, '// Set apiBase to a deployed backend if this page is hosted elsewhere (for example GitHub Pages). Leave it empty when the Worker serves this page.\nwindow.APP_CONFIG = { apiBase: "" };\n');
fs.writeFileSync(path.join(__dirname, 'docs/.nojekyll'), '');
const S = require('./lib/sample'); fs.mkdirSync(path.join(__dirname, 'demo'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'demo/gl-journal-lines.csv'), S.GL); fs.writeFileSync(path.join(__dirname, 'demo/account-mapping.csv'), S.MAPPING);
fs.writeFileSync(path.join(__dirname, 'demo/management-report.csv'), S.REPORT); fs.writeFileSync(path.join(__dirname, 'demo/commentary.txt'), S.COMMENTARY + '\n');
console.log('built docs/index.html (' + Math.round(html.length / 1024) + ' KB) and demo/');
