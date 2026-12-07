'use strict';
/**
 * Clinical code search (ICD-10-CM, LOINC). 2026-11-30.
 *
 *  - words match at the START of a word, in any order ("fever unsp" → Fever,
 *    unspecified; "2" in "type 2 diabetes" matches the word "2", not E10.21);
 *  - codes match with or without punctuation ("R509" → R50.9, "23457" → 2345-7);
 *  - synonyms are searched too (LOINC related names, e.g. CBC), plus a local
 *    synonym table for regional abbreviations (FBC, LFT, U&E …) — local.js;
 *  - ranking: exact code → code prefix → whole phrase in the name → all words
 *    in any order → synonym only; ties broken by how common it is (LOINC order
 *    rank, common-diagnosis list), then a name STARTING with the query, then the
 *    shorter (more general) name, then code.
 */
const LOCAL = require('./local');

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const bare = (s) => norm(s).replace(/[^a-z0-9]/g, '');
const words = (s) => ` ${norm(s).replace(/[^a-z0-9]+/g, ' ').trim()} `;    // " fever unspecified "
/** A token that can only mean a code: has a digit and 2+ characters ("r50", "j06", "2345"). A lone "2" is a word. */
const codeLike = (w) => w.length >= 2 && /\d/.test(w);

/** Pre-compute the search fields once, at cold start. */
function index(entries) {
    return entries.map((e) => ({
        e,
        c: bare(e.code),
        name: words(e.display),
        syn: words((e.synonyms || []).join(' '))
    }));
}

function rankOne(x, q, toks, qBare) {
    let viaSynonym = false;
    for (const w of toks) {
        if (x.name.includes(' ' + w)) continue;                 // word start in the name
        if (codeLike(w) && x.c.startsWith(w)) continue;          // part of a code
        if (x.syn.includes(' ' + w)) { viaSynonym = true; continue; }
        return -1;
    }
    if (qBare && x.c === qBare) return 0;
    if (qBare && x.c.startsWith(qBare)) return 1;
    if (x.name.includes(' ' + q)) return 2;                     // whole phrase in the name
    return viaSynonym ? 4 : 3;                                  // all words, any order / synonym only
}

function search(indexed, query, limit, catalog) {
    const max = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 50);
    const raw = words(query).trim();
    if (!raw) return indexed.slice(0, max).map((x) => x.e);

    // Local synonyms: the query itself, or its expansion (e.g. "fbc" → "cbc").
    const variants = [raw];
    // A single code-shaped token ("R50.9", "2345-7", "S72.001A") is searched as one code.
    if (/^[a-z0-9][a-z0-9.\-]*$/i.test(String(query).trim()) && codeLike(bare(query))) variants.unshift(bare(query));
    const local = (LOCAL[catalog] || {})[raw];
    if (local) variants.push(...[].concat(local));

    const best = new Map();
    for (const q of variants) {
        const toks = q.split(' ').filter(Boolean);
        const qBare = codeLike(bare(q)) ? bare(q) : '';
        for (const x of indexed) {
            const s = rankOne(x, q, toks, qBare);
            if (s < 0) continue;
            const prev = best.get(x);
            if (prev === undefined || s < prev) best.set(x, s);
        }
    }
    return [...best.entries()]
        .sort((a, b) =>
            a[1] - b[1] ||
            (a[0].e.rank || 1e9) - (b[0].e.rank || 1e9) ||
            Number(!a[0].name.startsWith(' ' + raw)) - Number(!b[0].name.startsWith(' ' + raw)) ||
            a[0].e.display.length - b[0].e.display.length ||
            a[0].e.code.localeCompare(b[0].e.code))
        .slice(0, max)
        .map(([x]) => x.e);
}

module.exports = { index, search, norm, bare };
