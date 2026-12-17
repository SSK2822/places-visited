// Turn a Beli export into a restore file the app can load.
//
//   node scripts/beli-to-restore.mjs beli-export.json [snapshot.json] [--since auto|YYYY-MM-DD] > beli-restore.json
//
// --since limits the *new* places to ones ranked on Beli on or after a date.
// `auto` uses the date of the newest Beli ranking already in the ledger, so
// only places ranked since the last import are added. Places already in the
// ledger are matched either way.
//
// The export comes from the unofficial beli-client (`pip install beli-client`,
// `beli login`, `beli export`), which writes beli-export.json. Run that on your
// own machine: it signs in to Beli as you.
//
// The snapshot defaults to backups/places.latest.json and is how places already
// in the ledger are recognised — by id, or by a loosened name for the ones whose
// names differ slightly ("Busan Gukbap" vs "Busan Gukbap (부산국밥)"). A match
// keeps the ledger's id, so the restore only fills Yash's rating and note if they
// are blank; everything else becomes a new place (the file sets addMissing).
//
// Load the output with Account → Restore from a backup. The preview shows every
// place it would add before anything is written. The snapshot is only as fresh
// as the last weekly backup — a place added since then can't be matched by name,
// but the restore still won't overwrite it if the ids happen to agree.
import { readFileSync } from 'node:fs'
import { CUISINES, DEFAULT_CITY } from '../src/lib/constants.js'

// Same as slugify in src/lib/utils.js (which can't be imported outside Vite),
// so ids made here match the ones the app makes.
function slugify(name, places) {
  const base =
    name
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'place'
  let out = base
  let i = 2
  while (places.some((p) => p.id === out)) out = `${base}-${i++}`
  return out
}

const args = process.argv.slice(2)
let since = null
const sinceAt = args.indexOf('--since')
if (sinceAt !== -1) {
  since = args[sinceAt + 1]
  args.splice(sinceAt, 2)
  if (since !== 'auto' && !/^\d{4}-\d{2}-\d{2}$/.test(since ?? '')) {
    console.error('--since takes "auto" or a date like 2026-12-01')
    process.exit(1)
  }
}
const [exportPath, snapshotPath = 'backups/places.latest.json'] = args
if (!exportPath) {
  console.error(
    'Usage: node scripts/beli-to-restore.mjs beli-export.json [snapshot.json] [--since auto|YYYY-MM-DD] > out.json',
  )
  process.exit(1)
}

const beli = JSON.parse(readFileSync(exportPath, 'utf8'))
if (!Array.isArray(beli.rated)) {
  console.error(`${exportPath} has no "rated" list — is it a beli-client JSON export (beli export -f json)?`)
  process.exit(1)
}
const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8')).places

// Beli's 0–10 score as a ledger rating. Each band includes its lower bound.
export function rank(score) {
  if (score < 4) return -1
  if (score < 6) return 0.5
  if (score < 7) return 1.25
  if (score < 8.5) return 2
  if (score < 9.4) return 2.5
  return 3
}

const cuisine = (label) => CUISINES.find((c) => c.endsWith(label))
// Beli's category decides first (a bar is a bar whatever it serves), then its
// cuisine tags, in order. Matched loosely, as Beli's codes aren't documented.
const BY_CATEGORY = [
  [/BAR|DRINK|COCKTAIL|WINE|BREW/, 'Bars'],
  [/COFFEE|CAFE/, 'Coffee'],
  [/BAK/, 'Bakery'],
  [/DESSERT|ICE|SWEET|TREAT/, 'Dessert'],
]
const BY_TAG = [
  [/korean|japanese|sushi|ramen|izakaya|omakase/, 'Korean & Japanese'],
  [/thai|vietnam|malay|indonesia|filipino|singapor|burmese|lao|cambodian/, 'Thai & SE Asian'],
  [/chinese|sichuan|szechuan|cantonese|taiwan|dim sum|dumpling|hong kong|hunan|dongbei/, 'Chinese & Taiwanese'],
  [/indian|nepal|himalaya|tibet|pakistan|bangladesh|sri lanka/, 'Indian & Himalayan'],
  [/mediterranean|middle eastern|greek|turkish|lebanese|israeli|yemeni|persian|falafel|halal/, 'Mediterranean & Middle Eastern'],
  [/mexican|latin|taco|peruvian|colombian|venezuelan|cuban|brazil|argentin/, 'Mexican & Latin'],
  [/pizza|italian|pasta/, 'Pizza & Italian'],
  [/boba|bubble tea|tea/, 'Boba & Tea'],
  [/coffee|café|cafe/, 'Coffee'],
  [/bakery|bagel|pastry|bread|donut|doughnut|cookie/, 'Bakery'],
  [/dessert|ice cream|gelato|frozen yogurt|froyo/, 'Dessert'],
  [/bar|cocktail|pub|brewery|wine/, 'Bars'],
  [/american|burger|diner|bbq|barbecue|sandwich|deli|brunch|breakfast|southern|steak/, 'American'],
]
function pickCuisine(row) {
  const cat = String(row.category ?? '').toUpperCase()
  for (const [re, label] of BY_CATEGORY) if (re.test(cat)) return cuisine(label)
  const tags = (row.cuisines ?? []).join(' | ').toLowerCase()
  for (const [re, label] of BY_TAG) if (re.test(tags)) return cuisine(label)
  return cuisine('Other')
}

const NYC = /^(new york|manhattan|brooklyn|queens|bronx|the bronx|staten island)/i
const pickCity = (row) => (!row.city || NYC.test(row.city) ? DEFAULT_CITY : row.city.trim())

// Names compared loosely: accents, punctuation, a trailing "NYC" and any
// non-Latin part dropped, so small spelling differences still match.
const loose = (name) =>
  slugify(name.replace(/\([^)]*\)/g, ''), []).replace(/-(nyc|ny)$/, '').replace(/^the-/, '')

const byId = new Map(snapshot.map((p) => [p.id, p]))
const byName = new Map(snapshot.map((p) => [loose(p.name), p]))

// A place ranked in two Beli categories appears twice; keep its higher score.
const rows = new Map()
for (const r of beli.rated) {
  if (r.score === null || r.score === undefined || !r.name) continue
  const prev = rows.get(r.business_id)
  if (!prev || r.score > prev.score) rows.set(r.business_id, r)
}

// When a place was ranked on Beli: the ranking date, else the last visit.
const rankedOn = (r) => (r.ranked_at ? r.ranked_at.slice(0, 10) : r.latest_visit || '')
const matchOf = (r) => byId.get(slugify(r.name, [])) ?? byName.get(loose(r.name))

let cutoff = since
if (since === 'auto') {
  cutoff = [...rows.values()].filter(matchOf).map(rankedOn).filter(Boolean).sort().at(-1) ?? null
  if (!cutoff) {
    console.error('--since auto: no Beli ranking matches the ledger, so there is no date to start from.')
    process.exit(1)
  }
}

const out = []
const counts = { added: 0, fills: 0, alreadyRated: 0, older: 0 }
const added = []
const takenIds = new Set(snapshot.map((p) => p.id))
for (const r of rows.values()) {
  const match = matchOf(r)
  const yk = rank(r.score)
  const note = String(r.note ?? '').trim()
  if (match) {
    if (match.yk !== null && match.yk !== undefined) counts.alreadyRated++
    else counts.fills++
    // Existing place: only what a restore may fill. No cuisine, so it is never
    // treated as a new place even if it vanished from the database meanwhile.
    out.push({ id: match.id, name: match.name, yk, ac: null, ykComment: note, acComment: '' })
    continue
  }
  // Same day counts as new: a place ranked that day may not be in the ledger
  // yet, and one that is has already matched above.
  if (cutoff && !(rankedOn(r) >= cutoff)) {
    counts.older++
    continue
  }
  const id = slugify(r.name, [...takenIds].map((id) => ({ id })))
  takenIds.add(id)
  counts.added++
  added.push(`  ${rankedOn(r) || '(no date)'}  ${r.score.toFixed(1)}  ${r.name}${r.city ? ` — ${r.city}` : ''}`)
  out.push({
    id,
    name: r.name.trim(),
    cuisine: pickCuisine(r),
    city: pickCity(r),
    visited: r.latest_visit || (r.ranked_at ? r.ranked_at.slice(0, 10) : ''),
    yk,
    ac: null,
    ykComment: note,
    acComment: '',
  })
}

process.stdout.write(
  JSON.stringify(
    {
      note: `Yash's Beli rankings from ${exportPath} (exported ${beli.exported_at ?? 'unknown'}). Load via Account → Restore from a backup.`,
      addMissing: true,
      places: out,
    },
    null,
    2,
  ) + '\n',
)
console.error(
  `${rows.size} ranked places: ${counts.added} new, ${counts.fills} existing with Yash's rating blank, ` +
    `${counts.alreadyRated} existing already rated by Yash (left as is)` +
    (cutoff ? `, ${counts.older} ranked before ${cutoff} skipped.` : '.'),
)
if (added.length) console.error(`New places:\n${added.sort().join('\n')}`)
