import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lstatSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const [, , role, digest, seed] = process.argv;
if (!process.permission || process.argv.length > 5 || !['original', 'candidate'].includes(role) ||
    !/^[a-f0-9]{64}$/.test(digest)) throw Error();
if (seed !== undefined && (!/^[1-9]\d*$/.test(seed) || !Number.isSafeInteger(Number(seed)))) throw Error();
const file = role === 'original' ? fileURLToPath(new URL('./targets/bytes/index.js', import.meta.url))
  : join(process.cwd(), 'candidate.cjs');
if (!lstatSync(file).isFile() || createHash('sha256').update(readFileSync(file)).digest('hex') !== digest) throw Error();
const bytes = createRequire(import.meta.url)(file);
if (![bytes, bytes.format, bytes.parse].every(fn => typeof fn === 'function')) throw Error();
const rows = [];
const encode = v => typeof v === 'number' ? { number: Object.is(v, -0) ? '-0' : String(v) } : v;
function check(api, value, options) {
  let outcome;
  try {
    const result = (api === 'bytes' ? bytes : bytes[api])(value, options);
    outcome = { returned: encode(result), type: typeof result };
  } catch (error) {
    outcome = { threw: String(error?.name), message: String(error?.message) };
  }
  rows.push([{ api, value: encode(value), options }, outcome]);
}

const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
function parsingCases() {
  // The numeric component is unique across passes; the seed also selects syntax.
  let state = Number(seed);
  const pick = list => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return list[Math.floor(state / 2 ** 32 * list.length)];
  };
  for (let i = 0; i < 256; i++) {
    const sign = pick(['', '+', '-', '--', ' +', '\t-']);
    const fraction = pick(['', '.', '.25', '.00', '.2.3', 'e-2', 'E+12', 'e']);
    const space = pick(['', ' ', '\t', '\u00a0', '  ']);
    const unit = pick([...units, 'kb', 'mB', 'KiB', 'GB!', 'bytes', '', 'pb ']);
    check('parse', `${sign}${Number(seed) * 256 + i}${fraction}${space}${unit}`);
  }
}

if (seed) parsingCases();
else baseline();
process.stdout.write(JSON.stringify(rows));

function baseline() {
  const options = [undefined, null, {}, { unit: 'bad' }, { unit: 1 },
    { decimalPlaces: -1 }, { decimalPlaces: 101 }, { decimalPlaces: 0 },
    { decimalPlaces: 3, fixedDecimals: true, unitSeparator: ' ', thousandsSeparator: ',' },
    ...units.flatMap(unit => [{ unit }, { unit: unit.toLowerCase(), thousandsSeparator: '_', decimalPlaces: 4 }])];
  const values = [0, -0, Number.NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER, null, true, {}, '', 'xyz', '12x', ' 3KB', '.5mb', '1e3', '-0'];
  for (const [power, unit] of units.entries()) {
    for (const delta of [-1, -0.01, 0, 0.01, 1, 512.25]) {
      const n = 1024 ** power + delta;
      values.push(n, -n);
    }
    for (const prefix of ['', '+', '-']) for (const suffix of [unit, unit.toLowerCase(), '  ' + unit, unit + ' ']) {
      values.push(prefix + '1.25' + suffix, prefix + '1024' + suffix);
    }
  }
  for (const value of values) {
    check('parse', value);
    for (const opts of typeof value === 'number' ? options : [undefined]) {
      check('bytes', value, opts);
      check('format', value, opts);
    }
  }
}
