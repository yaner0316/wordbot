'use strict';

const { requestChineseSenses } = require('./supabase-translations');

const POS_PATTERN = /^(noun|verb|adjective|adverb|preposition|pronoun|conjunction|interjection|determiner|phrase)$/;
const POS_ALIASES = Object.freeze({
    'n': 'noun',
    'n.': 'noun',
    'v': 'verb',
    'v.': 'verb',
    'vi': 'verb',
    'vi.': 'verb',
    'vt': 'verb',
    'vt.': 'verb',
    'intransitive verb': 'verb',
    'transitive verb': 'verb',
    'linking verb': 'verb',
    'modal verb': 'verb',
    'auxiliary verb': 'verb',
    'adj': 'adjective',
    'adj.': 'adjective',
    'adv': 'adverb',
    'adv.': 'adverb',
    'prep': 'preposition',
    'prep.': 'preposition',
    'pron': 'pronoun',
    'pron.': 'pronoun',
    'conj': 'conjunction',
    'conj.': 'conjunction',
    'int': 'interjection',
    'int.': 'interjection',
    'interj': 'interjection',
    'interj.': 'interjection',
    'det': 'determiner',
    'det.': 'determiner',
    'phrasal verb': 'phrase',
    'phrasal-verb': 'phrase',
    'verb phrase': 'phrase',
    'noun phrase': 'phrase',
    'idiom': 'phrase',
});

const GLOSS_LIMIT = 20;
const SENSE_CACHE_MAX_SIZE = 500;
const SENSE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const dictionarySenseCache = new Map();
const inFlightDictionaryLookups = new Map();
const DEFINITION_STOPWORDS = new Set([
    'a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'by', 'from',
    'or', 'and', 'as', 'is', 'are', 'be', 'being', 'that', 'who', 'which', 'what',
]);

function normalizeLookupWord(value) {
    const word = String(value || '').trim().toLowerCase();
    if (!/^[a-z]+(?:[ '-][a-z]+)*$/.test(word)) throw new Error('DICTIONARY_WORD_REQUIRED');
    return word;
}

function normalizeChineseGloss(value) {
    return String(value || '')
        .trim()
        .replace(/,/g, '，')
        .replace(/;/g, '；')
        .replace(/\(/g, '（')
        .replace(/\)/g, '）')
        .replace(/\s+/g, '')
        .replace(/。+$/, '');
}

function mergeGloss(cnMeaning, aliases) {
    const base = normalizeChineseGloss(cnMeaning);
    if (!/^[\u3400-\u9fff，、；（）·]{1,20}$/.test(base)) return base;
    let out = base;
    for (const raw of Array.isArray(aliases) ? aliases : []) {
        const alias = normalizeChineseGloss(raw);
        if (!/^[\u3400-\u9fff，、（）·]{1,8}$/.test(alias)) continue;
        if (alias === base || out.includes(alias)) continue;
        if (out.length + 1 + alias.length > GLOSS_LIMIT) break;
        out += '；' + alias;
    }
    return out;
}

function chineseSenseStems(cnMeaning) {
    return String(cnMeaning || '')
        .split(/[；;，,]/)
        .map(part => part.trim())
        .filter(Boolean)
        .map(part => {
            const noPrefix = part.replace(/^[使让令被]/, '');
            const stripped = noPrefix.replace(/[的地理者性化]+$/, '');
            return stripped.length >= 2 ? stripped : noPrefix;
        })
        .filter(stem => stem.length >= 2);
}

function stemEnglishToken(token) {
    if (token.length > 5 && token.endsWith('ily')) return token.slice(0, -3) + 'y';
    if (token.length > 4 && token.endsWith('ly')) return token.slice(0, -2);
    if (token.length > 5 && token.endsWith('ing')) return token.slice(0, -3);
    if (token.length > 4 && token.endsWith('ed')) return token.slice(0, -2);
    if (token.length > 4 && token.endsWith('es')) return token.slice(0, -2);
    if (token.length > 3 && token.endsWith('s')) return token.slice(0, -1);
    return token;
}

function definitionContentTokens(definition) {
    return String(definition || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
        .split(/\s+/)
        .filter(token => token.length >= 2 && !DEFINITION_STOPWORDS.has(token))
        .map(stemEnglishToken);
}

function definitionTokenOverlap(defA, defB) {
    const tokensA = new Set(definitionContentTokens(defA));
    const tokensB = new Set(definitionContentTokens(defB));
    const minSize = Math.min(tokensA.size, tokensB.size);
    if (!minSize) return { ratio: 0, minSize: 0 };
    let shared = 0;
    for (const token of tokensA) {
        if (tokensB.has(token)) shared++;
    }
    return { ratio: shared / minSize, minSize };
}

function chineseCharOverlap(cnA, cnB) {
    const charsA = new Set(String(cnA || '').replace(/[^\u3400-\u9fff]/g, '').split(''));
    const charsB = new Set(String(cnB || '').replace(/[^\u3400-\u9fff]/g, '').split(''));
    const minSize = Math.min(charsA.size, charsB.size);
    if (minSize < 2) return 0;
    let shared = 0;
    for (const ch of charsA) {
        if (charsB.has(ch)) shared++;
    }
    if (shared < 2) return 0;
    return shared / minSize;
}

function isNearDuplicateSense(existing, candidate) {
    const { ratio, minSize } = definitionTokenOverlap(existing.definition, candidate.definition);
    if (minSize >= 2 && ratio >= 0.75) return true;
    const stemsA = chineseSenseStems(existing.cnMeaning);
    const stemsB = chineseSenseStems(candidate.cnMeaning);
    const hasStemMatch = stemsA.some(a => stemsB.some(b => a === b || (a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a)))));
    if (hasStemMatch && ratio >= 0.25) return true;
    if (chineseCharOverlap(existing.cnMeaning, candidate.cnMeaning) >= 0.5 && ratio >= 0.3) return true;
    return false;
}

function mergeNearDuplicateSense(existing, candidate) {
    if (!existing.example && candidate.example) {
        existing.example = candidate.example;
        existing.exampleCN = candidate.exampleCN;
    }
    if (!existing.usageNote && candidate.usageNote) {
        existing.usageNote = candidate.usageNote;
    }
}

function normalizeDictionarySenses(entries, word = '') {
    const seenDefinitions = new Set();
    const senses = [];
    for (const entry of Array.isArray(entries) ? entries : []) {
        const cnMeaning = mergeGloss(String(entry?.cnMeaning || '').trim(), entry?.aliases);
        const definition = String(entry?.definition || '').trim();
        const partOfSpeech = String(entry?.partOfSpeech || '').trim().toLowerCase();
        const pos = POS_ALIASES[partOfSpeech] || partOfSpeech;
        const usageNote = String(entry?.usageNote || '').trim();
        const example = String(entry?.example || '').trim();
        const exampleCN = String(entry?.exampleCN || '').trim();
        const target = word.toLowerCase().replace(/\s+/g,' ');
        const hasExample = example.length >= 12 && example.length <= 240 && /[.!?]$/.test(example)
            && !/[<>\u3400-\u9fff]/.test(example) && /[\u3400-\u9fff]/.test(exampleCN)
            && exampleCN.length <= 180 && !/[<>]/.test(exampleCN)
            && (!target || (` ${example.toLowerCase().replace(/[^a-z '-]/g,' ').replace(/\s+/g,' ')} `).includes(` ${target} `));
        const definitionKey = `${pos}:${definition.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`;
        if (!/^[\u3400-\u9fff，、；（）·]{1,20}$/.test(cnMeaning) || !definition || definition.length > 280) continue;
        if (!POS_PATTERN.test(pos)) continue;
        if (seenDefinitions.has(definitionKey)) continue;
        seenDefinitions.add(definitionKey);
        const candidate = { partOfSpeech: pos, definition, cnMeaning,
            ...(/^[\u3400-\u9fff，。、“”；：（）·？！\s]{1,60}$/.test(usageNote) ? { usageNote } : {}),
            ...(hasExample ? {example,exampleCN} : {}),
        };
        const duplicateTarget = senses.find(existing => isNearDuplicateSense(existing, candidate));
        if (duplicateTarget) {
            mergeNearDuplicateSense(duplicateTarget, candidate);
            continue;
        }
        senses.push(candidate);
        if (senses.length === 5) break;
    }
    return senses;
}

function cloneSenses(senses) {
    return (Array.isArray(senses) ? senses : []).map(sense => ({ ...sense }));
}

function getCachedDictionaryEntry(word) {
    const entry = dictionarySenseCache.get(word);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
        dictionarySenseCache.delete(word);
        return null;
    }
    return entry;
}

function setCachedDictionaryEntry(word, entry) {
    if (dictionarySenseCache.size >= SENSE_CACHE_MAX_SIZE) {
        const oldestKey = dictionarySenseCache.keys().next().value;
        if (oldestKey !== undefined) dictionarySenseCache.delete(oldestKey);
    }
    dictionarySenseCache.set(word, { ...entry, expiresAt: Date.now() + SENSE_CACHE_TTL_MS });
}

function parseDictionaryJsonResponse(raw) {
    const cleaned = String(raw || '').replace(/^```(?:json)?\s*|\s*```$/gi, '').trim();
    try {
        return JSON.parse(cleaned);
    } catch {
        const arrayMatch = cleaned.match(/\[[\s\S]*\]/);
        if (arrayMatch) {
            try { return JSON.parse(arrayMatch[0]); } catch { /* fall through */ }
        }
        const objectMatch = cleaned.match(/\{[\s\S]*\}/);
        if (objectMatch) {
            try { return JSON.parse(objectMatch[0]); } catch { /* fall through */ }
        }
        return null;
    }
}

async function lookupDictionarySensesUncached(normalized, { request, allowSuggestion }) {
    const prompt = [
        '你是一名严谨的英汉学习词典编者，读者是中小学生。',
        '任务：判断这个词有几个孩子需要分别学习的常用核心意思。一个意思一张卡。',
        '判断方法：把两个中文译名互换，句子意思不变就是同一个意思，放同一张卡；不能互换且都是常用独立意思，才分开。',
        JSON.stringify(normalized),
        '1. 一张卡只讲一个意思、只给一个英文释义。不得把不能互换的两个意思写进同一张卡，也不得用分号在英文释义里并列不同概念。',
        '2. 同一个意思有多个常用中文译名时，cnMeaning 写最常用的一个（≤8字），其余放 aliases（每个≤8字，最多3个）。词性不同但意思相同的（如 fast 的“快的/快地”）合并成一张卡，partOfSpeech 填最常用的一个，usageNote 里注明另一种词性。',
        '3. 只收录中小学生/日常英语中常用、独立的义项；极罕见、古旧或生僻的词性/指代派生（如把动词义硬拆出一个罕见的“……者”名词义项，或把同一词根拆成“……的 / ……地”）、及物与不及物对立（如“爆炸”与“使爆炸”、“增加”与“使增加”）以及表达同一核心意思的近义微差不要单独列卡，合并成一张卡即可。通常1至3张，确有更多常用独立意思时最多5张。',
        '4. 每张卡包含 cnMeaning、aliases、definition、partOfSpeech（小写全称；短语一律用 phrase）、usageNote（全中文≤60字，说明适用场景或搭配、词性差异）、example 与 exampleCN（只体现这一个意思的完整例句及准确翻译；无法确定自然用法时省略例句）。',
        '正例：extremely → 一张卡“极其”，aliases ["非常","极度"]。',
        '正例：fast → 一张卡“快的”，aliases ["快地"]，usageNote 注明也可作副词。',
        '正例：low → 两张卡“音量小”“音调低”，虽然都是形容词。',
        '反例：carp 拆出“吹毛求疵”和“吹毛求疵者”两张卡 —— 后者极罕见且与前者核心意思重复，不要单独列卡。',
        '反例：把“正确的”“右边的”“权利”写成一张卡 —— 三者不能互换。',
        allowSuggestion ? '如果输入明显拼错且有可信的目标词，只返回对象 {"suggestedWord":"正确英文拼写"}；无法判断返回 []。' : '如果输入拼写无效或无法确定义项，只返回 []。',
        '只返回 JSON 数组，不要解释。',
    ].join('\n');
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        let raw;
        try {
            raw = await request(prompt);
        } catch (error) {
            lastError = error;
            if (attempt === 0) {
                await new Promise(resolve => setTimeout(resolve, 600));
                continue;
            }
            throw error;
        }
        const parsed = parseDictionaryJsonResponse(raw);
        if (!parsed) continue;
        if (Array.isArray(parsed) && !parsed.length) throw new Error('DICTIONARY_SENSES_NOT_FOUND');
        if (typeof parsed?.suggestedWord === 'string') {
            const candidate = parsed.suggestedWord.trim();
            if (!allowSuggestion || candidate.toLowerCase() === normalized || candidate.length > 80
                || !/^[a-z]+(?:[ '-][a-z]+)*$/i.test(candidate)) throw new Error('DICTIONARY_SENSES_NOT_FOUND');
            const senses = await lookupDictionarySenses(candidate, { request, allowSuggestion: false });
            throw Object.assign(new Error('DICTIONARY_SPELLING_SUGGESTION'), {
                code: 'DICTIONARY_SPELLING_SUGGESTION', suggestion: { word: candidate, senses },
            });
        }
        const senses = normalizeDictionarySenses(parsed, normalized);
        if (senses.length) return senses;
    }
    if (lastError) throw lastError;
    throw new Error('DICTIONARY_LOOKUP_FAILED');
}

async function lookupDictionarySenses(word, { request = requestChineseSenses, allowSuggestion = true } = {}) {
    const normalized = normalizeLookupWord(word);
    if (normalized.length > 80) throw new Error('DICTIONARY_WORD_REQUIRED');
    if (request !== requestChineseSenses) {
        return lookupDictionarySensesUncached(normalized, { request, allowSuggestion });
    }
    const cached = getCachedDictionaryEntry(normalized);
    if (cached) {
        if (cached.type === 'senses') return cloneSenses(cached.senses);
        if (cached.type === 'suggestion') {
            if (!allowSuggestion) throw new Error('DICTIONARY_SENSES_NOT_FOUND');
            throw Object.assign(new Error('DICTIONARY_SPELLING_SUGGESTION'), {
                code: 'DICTIONARY_SPELLING_SUGGESTION',
                suggestion: { word: cached.suggestion.word, senses: cloneSenses(cached.suggestion.senses) },
            });
        }
    }
    const inFlightKey = `${normalized}:${allowSuggestion ? '1' : '0'}`;
    if (inFlightDictionaryLookups.has(inFlightKey)) {
        const result = await inFlightDictionaryLookups.get(inFlightKey);
        return cloneSenses(result);
    }
    const promise = (async () => {
        try {
            const senses = await lookupDictionarySensesUncached(normalized, { request, allowSuggestion });
            setCachedDictionaryEntry(normalized, { type: 'senses', senses: cloneSenses(senses) });
            return senses;
        } catch (error) {
            if (error?.code === 'DICTIONARY_SPELLING_SUGGESTION' && error.suggestion) {
                setCachedDictionaryEntry(normalized, {
                    type: 'suggestion',
                    suggestion: { word: error.suggestion.word, senses: cloneSenses(error.suggestion.senses) },
                });
            }
            throw error;
        } finally {
            inFlightDictionaryLookups.delete(inFlightKey);
        }
    })();
    inFlightDictionaryLookups.set(inFlightKey, promise);
    const senses = await promise;
    return cloneSenses(senses);
}

module.exports = { lookupDictionarySenses, normalizeDictionarySenses };
