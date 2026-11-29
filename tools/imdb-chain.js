// Rebuilds the TV show and movie answer lists from IMDb's free datasets (datasets.imdbws.com,
// personal and non-commercial use; information courtesy of IMDb).
//
//   1. Download title.basics.tsv.gz and title.ratings.tsv.gz into a folder.
//   2. node tools/imdb-chain.js <that folder>            writes tools/chain-src/tv-shows.json and movies.json
//      node tools/imdb-chain.js <that folder> --stats    prints vote counts per tier, writes nothing
//   3. node tools/build-chain.js
//
// Rarity comes from how many IMDb votes a title has: the most-voted are Common, the long tail Priceless.
// Entries already in the lists keep their aliases ("GoT", "HIMYM") and can move up a tier by votes; ones IMDb
// doesn't have (or spells differently) stay as they were.
const fs = require('fs'), path = require('path'), zlib = require('zlib'), readline = require('readline');
const dir = process.argv[2];
const STATS = process.argv.includes('--stats');
if (!dir) { console.log('usage: node tools/imdb-chain.js <folder with the IMDb .tsv.gz files> [--stats]'); process.exit(1); }
const SRC = path.join(__dirname, 'chain-src');
const TIERS = ['common', 'uncommon', 'rare', 'legendary'];

// Votes needed for each tier (Common first). Below the last, a title isn't included.
const LISTS = {
  'tv-shows': { types: ['tvSeries', 'tvMiniSeries'], cut: [40000, 10000, 3000, 1000] },
  movies: { types: ['movie'], cut: [250000, 50000, 12000, 4000] }
};
const MIN = Math.min(...Object.values(LISTS).map(l => l.cut[3]));

const norm = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/&/g, 'and').replace(/^\s*the\s+/, '').replace(/[^a-z0-9]/g, '');
const lines = file => readline.createInterface({ input: fs.createReadStream(path.join(dir, file)).pipe(zlib.createGunzip()), crlfDelay: Infinity });

(async () => {
  const votes = new Map();
  for await (const l of lines('title.ratings.tsv.gz')) {
    const [id, , n] = l.split('\t');
    if (+n >= MIN) votes.set(id, +n);
  }
  const found = {};   // list id -> norm -> { title, votes }
  for (const id in LISTS) found[id] = new Map();
  for await (const l of lines('title.basics.tsv.gz')) {
    const [tconst, type, primary, , adult] = l.split('\t');
    const v = votes.get(tconst);
    if (!v || adult === '1') continue;
    for (const id in LISTS) {
      const L = LISTS[id];
      if (!L.types.includes(type) || v < L.cut[3]) continue;
      const k = norm(primary);
      if (k.length < 2 || primary.length > 40) continue;
      const have = found[id].get(k);
      if (!have || have.votes < v) found[id].set(k, { title: primary, votes: v });   // remakes: the better-known one
    }
  }

  for (const id in LISTS) {
    const L = LISTS[id];
    const tierOf = v => TIERS[L.cut.findIndex(c => v >= c)];
    const imdb = found[id];
    if (STATS) {
      const c = {}; imdb.forEach(t => c[tierOf(t.votes)] = (c[tierOf(t.votes)] || 0) + 1);
      console.log(id, imdb.size, JSON.stringify(c));
      continue;
    }
    const p = path.join(SRC, id + '.json');
    const d = JSON.parse(fs.readFileSync(p, 'utf8'));
    const tiers = { common: [], uncommon: [], rare: [], legendary: [] };
    const taken = new Set();
    let kept = 0, moved = 0;
    // Existing entries first: keep their aliases, take IMDb's tier when any of their names matches.
    for (const t of TIERS) for (const s of d.tiers[t] || []) {
      const keys = s.replace(/\|same:.*$/, '').split('|').map(norm).filter(Boolean);
      if (keys.some(k => taken.has(k))) continue;
      const hit = keys.map(k => imdb.get(k)).find(Boolean);
      // IMDb can move an entry up a tier, never down: reality TV and soaps get few votes but everyone knows them.
      const tier = hit ? TIERS[Math.min(TIERS.indexOf(t), TIERS.indexOf(tierOf(hit.votes)))] : t;
      if (tier !== t) moved++;
      tiers[tier].push(s);
      keys.forEach(k => taken.add(k));
      kept++;
    }
    // Then everything IMDb has that the list didn't, most-voted first.
    let added = 0;
    [...imdb.entries()].sort((a, b) => b[1].votes - a[1].votes).forEach(([k, t]) => {
      if (taken.has(k)) return;
      tiers[tierOf(t.votes)].push(t.title);
      taken.add(k);
      added++;
    });
    d.tiers = tiers;
    d.sources = [...new Set([...(d.sources || []), 'IMDb non-commercial datasets (datasets.imdbws.com), tiered by votes'])];
    fs.writeFileSync(p, JSON.stringify(d, null, 2) + '\n');
    console.log(`${id}: kept ${kept} (${moved} re-tiered), added ${added} from IMDb → ${TIERS.map(t => t + ' ' + tiers[t].length).join(', ')}`);
  }
})();
