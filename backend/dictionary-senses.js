'use strict';

const { requestChineseSenses } = require('./supabase-translations');

const POS_PATTERN = /^(noun|verb|adjective|adverb|preposition|pronoun|conjunction|interjection|determiner|phrase)$/;
const POS_ALIASES = Object.freeze({
    'phrasal verb': 'phrase',
    'phrasal-verb': 'phrase',
    'verb phrase': 'phrase',
    'noun phrase': 'phrase',
});

function normalizeLookupWord(value) {
    const word = String(value || '').trim().toLowerCase();
    if (!/^[a-z]+(?:[ '-][a-z]+)*$/.test(word)) throw new Error('DICTIONARY_WORD_REQUIRED');
    return word;
}

const GLOSS_LIMIT = 20;
function mergeGloss(cnMeaning, aliases) {
    if (!/^[\u3400-\u9fff，、；（）·]{1,20}$/.test(cnMeaning)) return cnMeaning;
    let out = cnMeaning;
    for (const raw of Array.isArray(aliases) ? aliases : []) {
        const alias = String(raw || '').trim();
        if (!/^[\u3400-\u9fff，、（）·]{1,8}$/.test(alias)) continue;
        if (alias === cnMeaning || out.includes(alias)) continue;
        if (out.length + 1 + alias.length > GLOSS_LIMIT) break;
        out += '；' + alias;
    }
    return out;
}

// One learning meaning per card. An interchangeable translation or part-of-speech change alone
// does not create a new meaning. Store one definition and primary POS, with other usage in the note.
// Display labels may coincide for distinct meanings and must never decide which card is removed.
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
        senses.push({ partOfSpeech: pos, definition, cnMeaning,
            ...(/^[\u3400-\u9fff，。、“”；：（）·？！\s]{1,60}$/.test(usageNote) ? { usageNote } : {}),
            ...(hasExample ? {example,exampleCN} : {}),
        });
        if (senses.length === 8) break;
    }
    return senses;
}

async function lookupDictionarySenses(word, { request = requestChineseSenses, allowSuggestion = true } = {}) {
    const normalized = normalizeLookupWord(word);
    if (normalized.length > 80) throw new Error('DICTIONARY_WORD_REQUIRED');
    const prompt = [
        '你是一名严谨的英汉学习词典编者，读者是中小学生。',
        '任务：判断这个词有几个孩子需要分别学习的意思。一个意思一张卡。',
        '判断方法：把两个中文译名互换，句子意思不变就是同一个意思，放同一张卡；不能互换就是不同意思，必须分开。',
        JSON.stringify(normalized),
        '1. 一张卡只讲一个意思、只给一个英文释义。不得把不能互换的两个意思写进同一张卡，也不得用分号在英文释义里并列不同概念。',
        '2. 同一个意思有多个常用中文译名时，cnMeaning 写最常用的一个（≤8字），其余放 aliases（每个≤8字，最多3个）。词性不同但意思相同的（如 fast 的“快的/快地”）合并成一张卡，partOfSpeech 填最常用的一个，usageNote 里注明另一种词性。',
        '3. 只有一个意思时只输出一张卡，不要凑数。通常1至3张，确有更多不同意思时最多5张。',
        '4. 每张卡包含 cnMeaning、aliases、definition、partOfSpeech（小写全称；短语一律用 phrase）、usageNote（全中文≤60字，说明适用场景或搭配、词性差异）、example 与 exampleCN（只体现这一个意思的完整例句及准确翻译）。',
        '正例：extremely → 一张卡“极其”，aliases ["非常","极度"]。',
        '正例：fast → 一张卡“快的”，aliases ["快地"]，usageNote 注明也可作副词。',
        '正例：low → 两张卡“音量小”“音调低”，虽然都是形容词。',
        '反例：把“正确的”“右边的”“权利”写成一张卡 —— 三者不能互换。',
        '反例：为凑够示例条数，漏掉一个常用意思。',
        '如果输入明显拼错且有可信的目标词，只返回 {"suggestedWord":"正确英文拼写"}；无法判断返回 []。',
        '只返回 JSON 数组，不要解释。',
    ].join('\n');
    for (let attempt = 0; attempt < 2; attempt++) {
        const raw = await request(prompt);
        let parsed;
        try { parsed = JSON.parse(String(raw).replace(/^```(?:json)?\s*|\s*```$/gi, '').trim()); } catch { continue; }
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
        if (senses.length) {
            const labels = new Set();
            const collisions = new Set();
            for (const { cnMeaning } of senses) {
                if (labels.has(cnMeaning)) collisions.add(cnMeaning);
                labels.add(cnMeaning);
            }
            if (collisions.size) {
                console.log(JSON.stringify({ event: 'dictionary_senses_label_collision', word: normalized, labels: [...collisions] }));
            }
            console.log(JSON.stringify({ event: 'dictionary_senses', word: normalized, count: senses.length }));
            return senses;
        }
    }
    throw new Error('DICTIONARY_LOOKUP_FAILED');
}

module.exports = { lookupDictionarySenses, normalizeDictionarySenses };
