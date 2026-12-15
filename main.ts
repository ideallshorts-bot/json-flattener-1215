// Fastest Nested JSON Flattener to Dotted CSV (make.fun program/v1).
// Reads the single JSON file in the input dir, flattens nested plain
// objects into dotted columns, and writes a sorted-column CSV table.
//
// Least-CPU strategy, tuned on the practice example plus synthetic
// log/wide/deep/arrays/text shapes:
//  - one native JSON.parse of the whole input;
//  - one recursive walk keyed by a trie of path nodes, so each leaf
//    hashes only its raw key in a small null-prototype child map
//    instead of building and hashing the full dotted name per row
//    (the dotted name is built once, when a path node is created;
//    a dotted key and the same nested path still share one column
//    because leaf registration goes through a name -> index map);
//  - per row, a flat [columnIndex, cellText, ...] pair list;
//  - only string and array cells can need CSV quoting, so numbers,
//    booleans and null skip the quoting scan entirely, and the scan
//    itself is a charCode loop (faster than a regex on short cells);
//  - header order is JavaScript's default string sort (UTF-16);
//  - sparse rows (fields < half the columns) are emitted by sorting
//    the row's field offsets by header position and filling the gaps
//    with native ','.repeat, which beats allocating a full-width
//    cells array and joining it when most columns are empty; dense
//    rows use that array + join. Output accumulates as one string.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
const name = readdirSync(inDir)[0];
const rows = JSON.parse(readFileSync(inDir + '/' + name, 'utf8'));

const colIndex = Object.create(null); // dotted column name -> index
const colNames = []; // index -> dotted column name
const rowPairs = new Array(rows.length);

// Quote exactly when the field holds a comma, quote, LF or CR;
// double any inner quotes. No other field is quoted.
function quote(s) {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 44 || c === 34 || c === 10 || c === 13) {
      return '"' + (s.indexOf('"') < 0 ? s : s.replace(/"/g, '""')) + '"';
    }
  }
  return s;
}

// Path trie node: kids maps a raw key to its child node, name is the
// dotted column name for this path, idx its column index once a leaf
// has registered it (-1 while the path only held nested objects).
const root = { kids: Object.create(null), name: '', idx: -1 };

function walk(obj, node, pairs) {
  const kids = node.kids;
  for (const key in obj) {
    const v = obj[key];
    let child = kids[key];
    if (child === undefined) {
      child = {
        kids: Object.create(null),
        name: node.name ? node.name + '.' + key : key,
        idx: -1,
      };
      kids[key] = child;
    }
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      walk(v, child, pairs); // nested plain object: flatten deeper
      continue;
    }
    let idx = child.idx;
    if (idx < 0) {
      idx = colIndex[child.name];
      if (idx === undefined) {
        idx = colNames.length;
        colIndex[child.name] = idx;
        colNames.push(child.name);
      }
      child.idx = idx;
    }
    if (typeof v === 'string') pairs.push(idx, quote(v));
    else if (v === null) pairs.push(idx, ''); // null: empty, column kept
    else if (typeof v === 'number') pairs.push(idx, '' + v);
    else if (typeof v === 'boolean') pairs.push(idx, v ? 'true' : 'false');
    else pairs.push(idx, quote(JSON.stringify(v))); // array: compact JSON
  }
}

for (let r = 0; r < rows.length; r++) {
  const pairs = [];
  walk(rows[r], root, pairs);
  rowPairs[r] = pairs;
}

const sorted = colNames.slice().sort(); // default UTF-16 order
const ncols = sorted.length;
const posOf = new Array(ncols); // column index -> header position
for (let i = 0; i < ncols; i++) posOf[colIndex[sorted[i]]] = i;

const header = new Array(ncols);
for (let i = 0; i < ncols; i++) header[i] = quote(sorted[i]);
let out = header.join(',') + '\n';

for (let r = 0; r < rows.length; r++) {
  const pairs = rowPairs[r];
  const fields = pairs.length / 2;
  if (fields * 2 < ncols) {
    // Sparse row: sort field offsets by header position, fill gaps.
    const offs = new Array(fields);
    for (let i = 0, j = 0; i < pairs.length; i += 2, j++) {
      pairs[i] = posOf[pairs[i]];
      offs[j] = i;
    }
    offs.sort((a, b) => pairs[a] - pairs[b]);
    let line = '';
    let emitted = 0; // columns already emitted on this line
    for (const o of offs) {
      const pos = pairs[o];
      const gap = emitted === 0 ? pos : pos - emitted + 1;
      // A literal comma beats ','.repeat(1) for the common small gap.
      line += gap === 1 ? ',' : gap > 1 ? ','.repeat(gap) : '';
      line += pairs[o + 1];
      emitted = pos + 1;
    }
    if (emitted === 0) line += ','.repeat(ncols - 1);
    else if (emitted < ncols) line += ','.repeat(ncols - emitted);
    out += line + '\n';
  } else {
    // Dense row (also covers ncols = 0): full-width array, holes
    // join as empty cells.
    const cells = new Array(ncols);
    for (let i = 0; i < pairs.length; i += 2) {
      cells[posOf[pairs[i]]] = pairs[i + 1];
    }
    out += cells.join(',') + '\n';
  }
}

const outName = name.endsWith('.in') ? name.slice(0, -3) + '.out' : name + '.out';
writeFileSync(outDir + '/' + outName, out);
