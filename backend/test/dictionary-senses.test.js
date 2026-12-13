const test = require('node:test');
const assert = require('node:assert/strict');
const { lookupDictionarySenses, normalizeDictionarySenses } = require('../dictionary-senses');

test('normalizes a dictionary response into distinct selectable senses', () => {
    const senses = normalizeDictionarySenses([
        { partOfSpeech: 'noun', definition: 'the side of a river', cnMeaning: '河岸' },
        { partOfSpeech: 'noun', definition: 'the side of a river', cnMeaning: '河岸' },
        { partOfSpeech: 'noun', definition: 'a financial institution', cnMeaning: '银行' },
    ]);

    assert.deepEqual(senses, [
        { partOfSpeech: 'noun', definition: 'the side of a river', cnMeaning: '河岸' },
        { partOfSpeech: 'noun', definition: 'a financial institution', cnMeaning: '银行' },
    ]);
});

test('merges synonymous labels for the same definition without merging different meanings', () => {
    assert.deepEqual(normalizeDictionarySenses([
        { partOfSpeech: 'noun', definition: 'A person with exceptional ability.', cnMeaning: '天才' },
        { partOfSpeech: 'noun', definition: 'a person with exceptional ability', cnMeaning: '天才人物' },
        { partOfSpeech: 'noun', definition: 'exceptional natural ability', cnMeaning: '天赋' },
    ]).map(sense => sense.cnMeaning), ['天才', '天赋']);
});

test('keeps a short Chinese usage note but never exposes an English usage note', () => {
    const senses = normalizeDictionarySenses([
        { partOfSpeech: 'noun', definition: 'a person with exceptional ability', cnMeaning: '天才', usageNote: '指能力非凡的人' },
        { partOfSpeech: 'noun', definition: 'exceptional natural ability', cnMeaning: '天赋', usageNote: 'natural ability' },
    ]);
    assert.equal(senses[0].usageNote, '指能力非凡的人');
    assert.equal(senses[1].usageNote, undefined);
});

test('rejects blank and excessively long definitions from a dictionary response', () => {
    const senses = normalizeDictionarySenses([
        { partOfSpeech: 'verb', definition: '', cnMeaning: '放置' },
        { partOfSpeech: 'verb', definition: 'x'.repeat(281), cnMeaning: '放置' },
        { partOfSpeech: 'verb', definition: 'to rest on a surface', cnMeaning: '放置' },
        { partOfSpeech: 'noun', definition: 'bank', cnMeaning: 'noun 银行' },
        { partOfSpeech: 'noun', definition: 'bank', cnMeaning: '<b>银行</b>' },
    ]);

    assert.deepEqual(senses, [{ partOfSpeech: 'verb', definition: 'to rest on a surface', cnMeaning: '放置' }]);
});

test('looks up a single English word and returns selectable dictionary senses', async () => {
    let requestedPrompt = '';
    const senses = await lookupDictionarySenses('bank', {
        request: async prompt => {
            requestedPrompt = prompt;
            return JSON.stringify([{ partOfSpeech: 'noun', definition: 'a financial institution', cnMeaning: '银行' }]);
        },
    });

    assert.match(requestedPrompt, /"bank"/);
    assert.deepEqual(senses, [{ partOfSpeech: 'noun', definition: 'a financial institution', cnMeaning: '银行' }]);
});

test('refuses a non-word before making a dictionary request', async () => {
    await assert.rejects(
        () => lookupDictionarySenses('bank/river', { request: async () => { throw new Error('must not fetch'); } }),
        /DICTIONARY_WORD_REQUIRED/
    );
});

test('English-only output never becomes a selectable sense and retries are bounded', async () => {
    let calls = 0;
    await assert.rejects(lookupDictionarySenses('bank', { request: async () => {
        calls++;
        return JSON.stringify([{ partOfSpeech: 'noun', definition: 'a financial institution', cnMeaning: 'bank' }]);
    } }), /DICTIONARY_LOOKUP_FAILED/);
    assert.equal(calls, 2);
});
test('unknown words return a distinct not-found error', async () => {
    await assert.rejects(lookupDictionarySenses('zzqqxx', { request: async () => '[]' }), /DICTIONARY_SENSES_NOT_FOUND/);
});

test('a misspelling offers the corrected dictionary entry without issuing senses for the typo', async () => {
    const prompts = [];
    const request = async prompt => {
        prompts.push(prompt);
        return prompts.length === 1 ? '{"suggestedWord":"nightmare"}'
            : JSON.stringify([{partOfSpeech:'noun',definition:'a frightening dream',cnMeaning:'噩梦'}]);
    };
    await assert.rejects(lookupDictionarySenses('ninghtmare', {request}), error => {
        assert.equal(error.code, 'DICTIONARY_SPELLING_SUGGESTION');
        assert.equal(error.suggestion.word, 'nightmare');
        assert.equal(error.suggestion.senses[0].cnMeaning, '噩梦');
        return true;
    });
    assert.equal(prompts.length, 2);
    assert.ok(prompts[1].includes('"nightmare"'));
});
test('sense lookup retains distinct real example sentences and rejects a missing-target example', async () => {
  const senses = await lookupDictionarySenses('take care of', { request: async () => JSON.stringify([
    {partOfSpeech:'phrase',definition:'look after a person',cnMeaning:'照顾',example:'I take care of my little sister after school.',exampleCN:'放学后我照顾妹妹。'},
    {partOfSpeech:'phrase',definition:'deal with a task',cnMeaning:'处理',example:'I take care of the paperwork before lunch.',exampleCN:'午饭前我处理文书工作。'},
    {partOfSpeech:'phrase',definition:'watch out',cnMeaning:'当心',example:'This is a sentence about another word.',exampleCN:'这是另一个词的句子。'},
  ]) });
  assert.equal(senses[0].example, 'I take care of my little sister after school.');
  assert.equal(senses[1].example, 'I take care of the paperwork before lunch.');
  assert.equal(senses[2].example, undefined);
});

test('a phrasal verb becomes a phrase sense instead of being dropped', () => {
    assert.deepEqual(normalizeDictionarySenses([
        { partOfSpeech: 'phrasal verb', definition: 'to look after someone', cnMeaning: '照顾' },
    ]), [{ partOfSpeech: 'phrase', definition: 'to look after someone', cnMeaning: '照顾' }]);
});

test('take care of yields selectable senses when the model calls it a phrasal verb', async () => {
    const senses = await lookupDictionarySenses('take care of', { request: async () => JSON.stringify([
        { partOfSpeech: 'phrasal verb', definition: 'to look after someone', cnMeaning: '照顾' },
        { partOfSpeech: 'phrasal verb', definition: 'to deal with a task', cnMeaning: '处理' },
    ]) });
    assert.deepEqual(senses.map(sense => sense.cnMeaning), ['照顾', '处理']);
    assert.ok(senses.every(sense => sense.partOfSpeech === 'phrase'));
});

test('same label with different definitions keeps both cards', () => {
    const senses = normalizeDictionarySenses([
        { partOfSpeech: 'noun', definition: 'a group of things', cnMeaning: '种类' },
        { partOfSpeech: 'adjective', definition: 'caring about others', cnMeaning: '种类' },
    ]);
    assert.equal(senses.length, 2);
});

test('aliases merge into the display label and respect the 20-character limit', () => {
    const [sense] = normalizeDictionarySenses([
        { partOfSpeech: 'adverb', definition: 'to a very great degree', cnMeaning: '极其', aliases: ['非常', '极度'] },
    ]);
    assert.equal(sense.cnMeaning, '极其；非常；极度');

    const cn = '一二三四五六七八九十一二三四五六七八';
    const [capped] = normalizeDictionarySenses([
        { partOfSpeech: 'noun', definition: 'x', cnMeaning: cn, aliases: ['九十'] },
    ]);
    assert.equal(capped.cnMeaning, cn);
});

test('english and over-long aliases are ignored', () => {
    const [sense] = normalizeDictionarySenses([
        {
            partOfSpeech: 'noun',
            definition: 'a financial institution',
            cnMeaning: '银行',
            aliases: ['bank', '银行', '钱庄', '一二三四五六七八九'],
        },
    ]);
    assert.equal(sense.cnMeaning, '银行；钱庄');
});

test('merges near-duplicate derivative senses like carp and preserves valid example', () => {
    const senses = normalizeDictionarySenses([
        {
            partOfSpeech: 'noun',
            definition: 'a large freshwater fish',
            cnMeaning: '鲤鱼',
            example: 'We caught several carp in the lake.',
            exampleCN: '我们在湖里钓到了几条鲤鱼。',
        },
        {
            partOfSpeech: 'verb',
            definition: 'to complain or find fault continually',
            cnMeaning: '吹毛求疵',
        },
        {
            partOfSpeech: 'noun',
            definition: 'a person who complains or finds fault continually',
            cnMeaning: '吹毛求疵者',
            example: 'He was known as a perpetual carp.',
            exampleCN: '他是个出了名的吹毛求疵者。',
        },
    ], 'carp');

    assert.deepEqual(senses.map(sense => sense.cnMeaning), ['鲤鱼', '吹毛求疵']);
    assert.equal(senses[1].example, 'He was known as a perpetual carp.');
    assert.equal(senses[1].exampleCN, '他是个出了名的吹毛求疵者。');
});

test('merges cross-POS cards with nearly identical English definitions', () => {
    const senses = normalizeDictionarySenses([
        { partOfSpeech: 'adjective', definition: 'moving at high speed', cnMeaning: '快的' },
        { partOfSpeech: 'adverb', definition: 'at high speed', cnMeaning: '快地' },
        { partOfSpeech: 'verb', definition: 'to eat no food for a period of time', cnMeaning: '斋戒' },
    ], 'fast');

    assert.deepEqual(senses.map(sense => sense.cnMeaning), ['快的', '斋戒']);
});

test('keeps genuinely distinct senses with different definitions', () => {
    const senses = normalizeDictionarySenses([
        { partOfSpeech: 'adjective', definition: 'giving out or reflecting light', cnMeaning: '明亮的' },
        { partOfSpeech: 'adjective', definition: 'intelligent and quick to learn', cnMeaning: '聪明的' },
    ], 'bright');

    assert.deepEqual(senses.map(sense => sense.cnMeaning), ['明亮的', '聪明的']);
});

test('accepts verb subtype POS labels, normalizes Chinese punctuation, and extracts wrapped JSON', async () => {
    const senses = await lookupDictionarySenses('explode', {
        request: async () => '结果如下：\n```json\n' + JSON.stringify([
            { partOfSpeech: 'intransitive verb', definition: 'to burst violently and noisily', cnMeaning: '爆炸, 爆裂。' },
            { partOfSpeech: 'vt.', definition: 'to increase very rapidly in number', cnMeaning: '激增' },
        ]) + '\n```',
    });

    assert.deepEqual(senses.map(s => ({ pos: s.partOfSpeech, cn: s.cnMeaning })), [
        { pos: 'verb', cn: '爆炸，爆裂' },
        { pos: 'verb', cn: '激增' },
    ]);
});

test('merges transitive/intransitive near-duplicate senses like 爆炸 and 使爆炸', () => {
    const senses = normalizeDictionarySenses([
        { partOfSpeech: 'verb', definition: 'to burst violently with a loud noise', cnMeaning: '爆炸' },
        { partOfSpeech: 'transitive verb', definition: 'to cause something to burst violently with a loud noise', cnMeaning: '使爆炸' },
        { partOfSpeech: 'verb', definition: 'to increase very rapidly in amount or degree', cnMeaning: '激增' },
    ], 'explode');

    assert.deepEqual(senses.map(sense => sense.cnMeaning), ['爆炸', '激增']);
});
