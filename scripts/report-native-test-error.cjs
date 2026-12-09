// Surface the real native error in the public check annotations; keep full logs as artifacts.
const fs = require('node:fs');
const text = fs.readFileSync(process.argv[2], 'utf8');
const lines = text.split(/\r?\n/);
const selected = lines.filter(line => /error:|failed|failure|exception|cannot|could not/i.test(line)).slice(-18);
const detail = (selected.length ? selected : lines.slice(-30)).join('\n').slice(-9000);
const escape = value => value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
console.error('::error title=Native UI smoke failure::' + escape(detail));
console.error(lines.slice(-100).join('\n'));
