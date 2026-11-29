// Confusion-matrix report for the 40-case holdout set (report-only, exit 0).
// Run: npm run test:report  (node test/eval-report.mjs)
//
// The 26-case regression set is reported SEPARATELY by `npm run test:eval`
// — never merged into one "66/66" style claim. False negatives (urgent
// messages the scorer missed) are listed first: a missed urgent message
// is worse than an occasional false positive.
import { HOLDOUT_CASES } from './eval-holdout.mjs'
import { scoreMessage } from '../src/scoring.mjs'

const BUCKETS = ['urgent', 'fyi', 'noise']
// matrix[actual][predicted] = count
const matrix = Object.fromEntries(BUCKETS.map(a => [a, Object.fromEntries(BUCKETS.map(p => [p, 0]))]))
const misses = []

for (const c of HOLDOUT_CASES) {
  const { score, bucket } = scoreMessage({ text: c.text })
  matrix[c.expect][bucket]++
  if (bucket !== c.expect) misses.push({ ...c, got: bucket, score })
}

const total = HOLDOUT_CASES.length
const correct = BUCKETS.reduce((n, b) => n + matrix[b][b], 0)

console.log(`Holdout confusion matrix (n=${total}; rows = actual, columns = predicted)\n`)
console.log(`            pred urgent  pred fyi  pred noise`)
for (const a of BUCKETS) {
  const row = BUCKETS.map(p => String(matrix[a][p]).padStart(10)).join('')
  console.log(`actual ${a.padEnd(7)}${row}`)
}

console.log('\nPer-class precision / recall / F1:')
for (const b of BUCKETS) {
  const tp = matrix[b][b]
  const predicted = BUCKETS.reduce((n, a) => n + matrix[a][b], 0)
  const actual = BUCKETS.reduce((n, p) => n + matrix[b][p], 0)
  const precision = predicted ? tp / predicted : 0
  const recall = actual ? tp / actual : 0
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0
  console.log(`  ${b.padEnd(7)} P=${precision.toFixed(2)}  R=${recall.toFixed(2)}  F1=${f1.toFixed(2)}  (TP ${tp}/${actual} actual, ${predicted} predicted)`)
}
console.log(`\nOverall accuracy: ${correct}/${total} (${(100 * correct / total).toFixed(1)}%)`)

const falseNegatives = misses.filter(m => m.expect === 'urgent')
const falsePositives = misses.filter(m => m.got === 'urgent')
const otherMisses = misses.filter(m => m.expect !== 'urgent' && m.got !== 'urgent')

console.log(`\nFALSE NEGATIVES — urgent missed (${falseNegatives.length}, scored as fyi/noise):`)
for (const m of falseNegatives) {
  console.log(`  [${m.lang}/${m.cat}] got=${m.got} (${m.score})  ${m.text}  — ${m.note}`)
}
console.log(`\nFALSE POSITIVES — scored urgent but not urgent (${falsePositives.length}):`)
for (const m of falsePositives) {
  console.log(`  [${m.lang}/${m.cat}] expect=${m.expect} (${m.score})  ${m.text}  — ${m.note}`)
}
console.log(`\nOther misses (${otherMisses.length}):`)
for (const m of otherMisses) {
  console.log(`  [${m.lang}/${m.cat}] expect=${m.expect} got=${m.got} (${m.score})  ${m.text}  — ${m.note}`)
}
