'use strict';

const englishWords = require('an-array-of-english-words');
const highSchoolVocabulary = require('./reference/high-school-vocabulary-2025.json');

const DICT_WORDS = new Set(englishWords);
DICT_WORDS.add('a');
DICT_WORDS.add('i');
DICT_WORDS.add('ok');
DICT_WORDS.add('tv');

for (const entry of highSchoolVocabulary.entries || []) {
    const tokens = String(entry || '').toLowerCase().match(/[a-z]+/g) || [];
    for (const token of tokens) {
        if (token.length >= 2) DICT_WORDS.add(token);
    }
}

const PROPER_NOUN_WORDS = new Set([
    // Continents, oceans, major countries, nationalities, languages
    'africa', 'african', 'america', 'american', 'antarctica', 'antarctic', 'arctic',
    'asia', 'asian', 'atlantic', 'australia', 'australian', 'austria', 'austrian',
    'belgium', 'belgian', 'brazil', 'brazilian', 'britain', 'british',
    'cambodia', 'cambodian', 'canada', 'canadian', 'china', 'chinese',
    'denmark', 'danish', 'egypt', 'egyptian', 'england', 'english',
    'europe', 'european', 'finland', 'finnish', 'france', 'french', 'frenchman', 'frenchmen',
    'germany', 'german', 'greece', 'greek', 'holland', 'dutch',
    'india', 'indian', 'indonesia', 'indonesian', 'ireland', 'irish',
    'italy', 'italian', 'japan', 'japanese', 'korea', 'korean',
    'laos', 'laotian', 'malaysia', 'malaysian', 'mexico', 'mexican',
    'netherlands', 'new zealand', 'norway', 'norwegian', 'pacific',
    'pakistan', 'pakistani', 'philippines', 'filipino', 'poland', 'polish',
    'portugal', 'portuguese', 'russia', 'russian', 'scotland', 'scottish',
    'singapore', 'singaporean', 'spain', 'spanish', 'sweden', 'swedish',
    'switzerland', 'swiss', 'tanzania', 'tanzanian', 'thailand', 'thai',
    'turkey', 'turkish', 'ukraine', 'ukrainian', 'vietnam', 'vietnamese',
    'wales', 'welsh', 'london', 'paris', 'tokyo', 'beijing', 'shanghai',
    'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
    'january', 'february', 'march', 'april', 'may', 'june',
    'july', 'august', 'september', 'october', 'november', 'december',
]);

const CONTRACTIONS = new Set([
    "aren't", "can't", "couldn't", "didn't", "doesn't", "don't",
    "hadn't", "hasn't", "haven't", "he'd", "he'll", "he's",
    "here's", "i'd", "i'll", "i'm", "i've", "isn't", "it's",
    "let's", "mightn't", "mustn't", "shan't", "she'd", "she'll", "she's",
    "shouldn't", "that's", "there's", "they'd", "they'll", "they're", "they've",
    "wasn't", "we'd", "we'll", "we're", "we've", "weren't",
    "what's", "where's", "who's", "won't", "wouldn't",
    "you'd", "you'll", "you're", "you've",
]);

const SINGLE_LETTER_HYPHEN_PREFIXES = new Set(['a', 'b', 'c', 'e', 't', 'u', 'v', 'x']);

function normalizeApostrophes(value) {
    return String(value || '').trim().replace(/[’‘]/g, "'");
}

function isSingleLetterWord(value) {
    const clean = String(value || '').trim().toLowerCase();
    return /^[a-z]$/.test(clean);
}

function isRegularDerivedAdverb(lower) {
    if (lower.endsWith('bly') && lower.length > 5) {
        const ble = lower.slice(0, -1) + 'e';
        if (DICT_WORDS.has(ble)) return true;
    }
    if (lower.endsWith('ically') && lower.length > 7) {
        const ic = lower.slice(0, -4);
        if (DICT_WORDS.has(ic)) return true;
    }
    return false;
}

function isKnownSimpleWord(lower, { allowSingleLetter = false } = {}) {
    if (!lower || !/^[a-z']+$/.test(lower)) return false;
    if (lower.length === 1) {
        return lower === 'a' || lower === 'i' || allowSingleLetter;
    }
    if (CONTRACTIONS.has(lower)) return true;
    if (lower.endsWith("'s") && lower.length > 3) {
        return isKnownSimpleWord(lower.slice(0, -2), { allowSingleLetter: false });
    }
    if (lower.endsWith("s'") && lower.length > 3) {
        return isKnownSimpleWord(lower.slice(0, -1), { allowSingleLetter: false });
    }
    if (DICT_WORDS.has(lower) || PROPER_NOUN_WORDS.has(lower)) return true;
    return isRegularDerivedAdverb(lower);
}

function isKnownEnglishToken(rawToken, { allowSingleLetter = false } = {}) {
    const clean = normalizeApostrophes(rawToken);
    if (!clean || !/^[a-z]+(?:['-][a-z]+)*'?$/i.test(clean)) return false;
    const lower = clean.toLowerCase();
    if (!lower.includes('-')) {
        return isKnownSimpleWord(lower, { allowSingleLetter });
    }
    const segments = lower.split('-');
    if (segments.some(seg => !seg)) return false;
    if (segments.length >= 2 && segments[0].length === 1 && SINGLE_LETTER_HYPHEN_PREFIXES.has(segments[0])) {
        return segments.slice(1).every(seg => isKnownSimpleWord(seg, { allowSingleLetter: false }));
    }
    return segments.every(seg => isKnownSimpleWord(seg, { allowSingleLetter: false }));
}

function isValidEnglishOption(optionText, { allowSingleLetter = false } = {}) {
    const clean = normalizeApostrophes(optionText).replace(/^[A-D]\.\s*/i, '').trim();
    if (!clean || clean.length > 100) return false;
    const parts = clean.split(/\s+/);
    if (!parts.length) return false;
    return parts.every(part => isKnownEnglishToken(part, { allowSingleLetter }));
}

module.exports = {
    DICT_WORDS,
    PROPER_NOUN_WORDS,
    isSingleLetterWord,
    isKnownEnglishToken,
    isValidEnglishOption,
};
