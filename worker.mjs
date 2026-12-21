import { createRequire } from 'node:module';

const bytes = createRequire(import.meta.url)(process.argv[2]);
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
process.stdout.write(JSON.stringify(rows));
