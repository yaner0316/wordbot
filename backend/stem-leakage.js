'use strict';

const { DICT_WORDS } = require('./english-lexicon');
const { inflectWord } = require('./word-inflector');

const STOPWORDS = new Set([
    'a', 'an', 'the', 'and', 'or', 'but', 'if', 'of', 'in', 'on', 'at', 'to', 'for', 'by', 'with',
    'from', 'into', 'onto', 'upon', 'about', 'above', 'below', 'under', 'over', 'after', 'before',
    'between', 'through', 'during', 'without', 'within', 'against', 'among', 'around', 'near',
    'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'having',
    'do', 'does', 'did', 'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must',
    'i', 'me', 'my', 'mine', 'we', 'us', 'our', 'ours', 'you', 'your', 'yours',
    'he', 'him', 'his', 'she', 'her', 'hers', 'it', 'its', 'they', 'them', 'their', 'theirs',
    'this', 'that', 'these', 'those', 'who', 'whom', 'whose', 'which', 'what', 'where', 'when',
    'why', 'how', 'than', 'then', 'there', 'here', 'not', 'no', 'yes', 'so', 'as', 'very',
    'more', 'most', 'less', 'least', 'many', 'much', 'some', 'any', 'all', 'both', 'each', 'every',
    'other', 'another', 'such', 'only', 'just', 'even', 'also', 'still', 'already', 'yet', 'ever',
    'never', 'always', 'often', 'sometimes', 'usually', 'because', 'while', 'although', 'though',
    'since', 'until', 'unless', 'whether', 'one', 'two', 'three', 'four', 'five',
]);

const GENERIC_COMPOUND_PARTS = new Set([
    ...STOPWORDS,
    'thing', 'things', 'body', 'time', 'work', 'make', 'take', 'give', 'come', 'look', 'hand',
    'back', 'down', 'side', 'line', 'room', 'ways', 'way', 'good', 'well', 'high', 'long',
    'hard', 'fast', 'free', 'full', 'half', 'self', 'like', 'home', 'land', 'life', 'part',
]);

const IRREGULAR_INFLECTION_GROUPS = [
    ['be', 'am', 'is', 'are', 'was', 'were', 'been', 'being'],
    ['have', 'has', 'had', 'having'],
    ['do', 'does', 'did', 'done', 'doing'],
    ['go', 'goes', 'went', 'gone', 'going'],
    ['good', 'better', 'best'],
    ['bad', 'worse', 'worst'],
    ['far', 'farther', 'farthest', 'further', 'furthest'],
    ['little', 'less', 'least'],
    ['many', 'much', 'more', 'most'],
    ['child', 'children'],
    ['man', 'men'],
    ['woman', 'women'],
    ['foot', 'feet'],
    ['tooth', 'teeth'],
    ['goose', 'geese'],
    ['mouse', 'mice'],
    ['person', 'people'],
    ['leaf', 'leaves'],
    ['knife', 'knives'],
    ['life', 'lives'],
    ['wife', 'wives'],
    ['wolf', 'wolves'],
    ['shelf', 'shelves'],
    ['half', 'halves'],
    ['thief', 'thieves'],
    ['loaf', 'loaves'],
    ['calf', 'calves'],
];

const IRREGULAR_INFLECTIONS_MAP = new Map();
for (const group of IRREGULAR_INFLECTION_GROUPS) {
    for (const form of group) {
        IRREGULAR_INFLECTIONS_MAP.set(form, group);
    }
}

const IRREGULAR_COGNATE_GROUPS = [
    ['choose', 'choice', 'choices'],
    ['decide', 'decision', 'decisions', 'decisive'],
    ['succeed', 'success', 'successful', 'successfully'],
    ['believe', 'belief', 'beliefs'],
    ['die', 'death', 'dead', 'deadly'],
    ['strong', 'strength', 'strengthen'],
    ['long', 'length', 'lengthen'],
    ['high', 'height', 'heighten'],
    ['wide', 'width', 'widen'],
    ['deep', 'depth', 'deepen'],
    ['broad', 'breadth', 'broaden'],
    ['warm', 'warmth'],
    ['true', 'truth', 'truthful'],
    ['grow', 'growth'],
    ['wise', 'wisdom'],
    ['free', 'freedom'],
    ['know', 'knowledge'],
    ['prove', 'proof'],
    ['lose', 'loss', 'losses'],
    ['sell', 'sale', 'sales'],
    ['speak', 'speech', 'speeches'],
    ['think', 'thought', 'thoughts', 'thoughtful', 'thoughtless'],
    ['fly', 'flight', 'flights'],
    ['see', 'sight'],
    ['weigh', 'weight'],
    ['explain', 'explanation', 'explanations'],
    ['describe', 'description', 'descriptions'],
    ['pronounce', 'pronunciation'],
    ['solve', 'solution', 'solutions'],
    ['destroy', 'destruction', 'destructive'],
    ['produce', 'production', 'product', 'products', 'productive'],
    ['receive', 'reception', 'receipt'],
    ['permit', 'permission'],
    ['admit', 'admission'],
    ['repeat', 'repetition'],
    ['compete', 'competition', 'competitive', 'competitor'],
    ['able', 'ability', 'abilities', 'unable', 'enable'],
    ['angry', 'anger'],
    ['hungry', 'hunger'],
    ['proud', 'pride'],
    ['brave', 'bravery'],
    ['poor', 'poverty'],
    ['marry', 'marriage'],
    ['vary', 'variety', 'various'],
    ['please', 'pleasure', 'pleasant'],
    ['fail', 'failure', 'failures'],
    ['arrive', 'arrival'],
    ['enter', 'entrance'],
    ['compare', 'comparison'],
    ['hot', 'heat'],
];

const IRREGULAR_COGNATES_MAP = new Map();
for (const group of IRREGULAR_COGNATE_GROUPS) {
    for (const form of group) {
        IRREGULAR_COGNATES_MAP.set(form, group);
    }
}

const PREFIXES = [
    'counter', 'super', 'inter', 'trans', 'under', 'over', 'anti', 'semi', 'auto',
    'mis', 'dis', 'non', 'pre', 'pro', 'sub', 'out', 'un', 'in', 'im', 'il', 'ir', 're',
];

const SUFFIXES = [
    'ization', 'isation', 'ational', 'itional', 'iveness', 'fulness', 'lessness',
    'ability', 'ibility', 'ically', 'ment', 'tion', 'sion', 'ation', 'ition',
    'ness', 'less', 'able', 'ible', 'ious', 'eous', 'ative', 'itive', 'ship', 'hood',
    'ward', 'wise', 'like', 'ful', 'ous', 'ive', 'ial', 'ical', 'ity', 'ary', 'ory',
    'ery', 'ian', 'ese', 'ster', 'men', 'man', 'ist', 'ism', 'ize', 'ise', 'ate', 'ify',
    'ant', 'ent', 'ance', 'ence', 'ancy', 'ency', 'ing', 'est', 'ers', 'ies', 'ied',
    'ed', 'er', 'or', 'ee', 'ly', 'ty', 'al', 'ic', 'en', 'fy', 'es', 's', 'y', 'n',
];

function escapeRegExp(text) {
    return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeAlpha(token) {
    return String(token || '').toLowerCase().replace(/[^a-z]/g, '');
}

function getInflectionForms(word) {
    const clean = String(word || '').trim().toLowerCase();
    const forms = new Set();
    if (!clean) return forms;
    forms.add(clean);
    for (const formKey of ['plural', 'third_singular', 'past', 'past_participle', 'present_participle']) {
        try {
            const inflected = inflectWord(clean, formKey);
            if (inflected) forms.add(inflected.toLowerCase());
        } catch {}
    }
    if (!clean.endsWith('s')) forms.add(clean + 's');
    if (/(?:s|x|z|ch|sh)$/.test(clean)) forms.add(clean + 'es');
    if (/[^aeiou]y$/.test(clean)) {
        forms.add(clean.slice(0, -1) + 'ies');
        forms.add(clean.slice(0, -1) + 'ied');
    }
    if (clean.endsWith('e')) forms.add(clean + 'd');
    if (/^[a-z]+$/.test(clean)) {
        for (const form of IRREGULAR_INFLECTIONS_MAP.get(clean) || []) {
            forms.add(form);
        }
    }
    return forms;
}

function deriveMorphologicalRoots(word) {
    const clean = normalizeAlpha(word);
    if (!clean || clean.length < 4) return new Set();
    const roots = new Set([clean]);
    const queue = [clean];
    const visited = new Set([clean]);

    while (queue.length > 0 && visited.size < 48) {
        const current = queue.shift();
        for (const prefix of PREFIXES) {
            if (current.startsWith(prefix) && current.length - prefix.length >= 4) {
                const next = current.slice(prefix.length);
                if (!visited.has(next)) {
                    visited.add(next);
                    roots.add(next);
                    queue.push(next);
                }
            }
        }
        for (const suffix of SUFFIXES) {
            if (current.endsWith(suffix) && current.length - suffix.length >= 4) {
                const next = current.slice(0, current.length - suffix.length);
                if (next.endsWith('i') && next.length >= 4) {
                    const yForm = next.slice(0, -1) + 'y';
                    if (!visited.has(yForm)) {
                        visited.add(yForm);
                        roots.add(yForm);
                        queue.push(yForm);
                    }
                }
                if (next.length >= 4 && next[next.length - 1] === next[next.length - 2]) {
                    const single = next.slice(0, -1);
                    if (single.length >= 4 && !visited.has(single)) {
                        visited.add(single);
                        roots.add(single);
                        queue.push(single);
                    }
                }
                if (!visited.has(next)) {
                    visited.add(next);
                    roots.add(next);
                    queue.push(next);
                }
                const withE = next + 'e';
                if (!visited.has(withE)) {
                    visited.add(withE);
                    roots.add(withE);
                }
            }
        }
    }

    for (const sibling of IRREGULAR_COGNATES_MAP.get(clean) || []) {
        roots.add(sibling);
    }

    return new Set([...roots].filter(root => root.length >= 4));
}

function deriveCompoundParts(word) {
    const clean = normalizeAlpha(word);
    const parts = new Set();
    if (!clean || clean.length < 7) return parts;
    for (let split = 3; split <= clean.length - 4; split += 1) {
        const left = clean.slice(0, split);
        const right = clean.slice(split);
        if (DICT_WORDS.has(left) && DICT_WORDS.has(right)) {
            if (left.length >= 4 && !GENERIC_COMPOUND_PARTS.has(left)) parts.add(left);
            if (right.length >= 4 && !GENERIC_COMPOUND_PARTS.has(right)) parts.add(right);
        }
    }
    return parts;
}

function findStemLeakages({ stem, targetWord, answerWord } = {}) {
    const rawStem = String(stem || '');
    const targetLower = String(targetWord || '').trim().toLowerCase();
    const answerLower = String(answerWord || targetLower).trim().toLowerCase();
    const blankMatch = rawStem.match(/_{3,}/);
    const blankIndex = blankMatch ? blankMatch.index : -1;
    const blankLen = blankMatch ? blankMatch[0].length : 0;

    const exactLeaks = [];
    const inflectionLeaks = [];
    const cognateLeaks = [];
    const compoundLeaks = [];
    let revealedAfterBlank = false;

    const recordExactOrInflection = (token, index, isExact) => {
        if (isExact) exactLeaks.push(token);
        else inflectionLeaks.push(token);
        if (blankIndex >= 0 && index >= blankIndex + blankLen) {
            revealedAfterBlank = true;
        }
    };

    // Multi-word exact phrase check
    for (const phrase of new Set([targetLower, answerLower].filter(p => p && p.includes(' ')))) {
        const regex = new RegExp(`\\b${escapeRegExp(phrase)}\\b`, 'gi');
        for (const match of rawStem.matchAll(regex)) {
            recordExactOrInflection(match[0], match.index, true);
        }
    }

    // Build single-word target forms, roots, and compound parts
    const singleTargets = new Set(
        [targetLower, answerLower]
            .filter(w => w && !w.includes(' '))
            .map(w => w.replace(/[^a-z'-]/g, ''))
            .filter(Boolean)
    );
    const exactForms = new Set(singleTargets);
    const inflectedForms = new Set();
    const targetRoots = new Set();
    const targetCompounds = new Set();

    for (const ref of singleTargets) {
        for (const inf of getInflectionForms(ref)) {
            if (!exactForms.has(inf)) inflectedForms.add(inf);
        }
        for (const root of deriveMorphologicalRoots(ref)) {
            targetRoots.add(root);
        }
        for (const part of deriveCompoundParts(ref)) {
            targetCompounds.add(part);
        }
    }

    const maskedStem = rawStem.replace(/_{3,}/g, m => ' '.repeat(m.length));
    for (const match of maskedStem.matchAll(/[a-zA-Z]+(?:['’-][a-zA-Z]+)*/g)) {
        const raw = match[0];
        const lower = raw.toLowerCase().replace(/[’‘]/g, "'");
        const alpha = normalizeAlpha(raw);
        if (!alpha) continue;

        if (exactForms.has(lower)) {
            recordExactOrInflection(raw, match.index, true);
            continue;
        }
        if (inflectedForms.has(lower)) {
            recordExactOrInflection(raw, match.index, false);
            continue;
        }

        if (alpha.length < 4 || STOPWORDS.has(alpha)) continue;

        const tokenRoots = deriveMorphologicalRoots(alpha);
        if ([...tokenRoots].some(root => targetRoots.has(root))) {
            cognateLeaks.push(raw);
            continue;
        }

        const tokenCompounds = deriveCompoundParts(alpha);
        if (
            targetCompounds.has(alpha)
            || (alpha.length >= 4 && !GENERIC_COMPOUND_PARTS.has(alpha) && [...targetCompounds].some(part => part === alpha))
            || [...tokenCompounds].some(part => targetRoots.has(part) || targetCompounds.has(part))
        ) {
            compoundLeaks.push(raw);
        }
    }

    const hasLeak = exactLeaks.length > 0
        || inflectionLeaks.length > 0
        || cognateLeaks.length > 0
        || compoundLeaks.length > 0;

    return {
        hasLeak,
        revealedAfterBlank,
        exactLeaks,
        inflectionLeaks,
        cognateLeaks,
        compoundLeaks,
    };
}

function hasStemAnswerOrCognateLeak(input) {
    return findStemLeakages(input).hasLeak;
}

module.exports = {
    findStemLeakages,
    hasStemAnswerOrCognateLeak,
    deriveMorphologicalRoots,
    deriveCompoundParts,
    getInflectionForms,
};
