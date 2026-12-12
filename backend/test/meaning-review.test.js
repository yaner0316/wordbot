const test = require('node:test');
const assert = require('node:assert/strict');

const {
    evaluateMeaningAnswer,
    evaluateMultiMeaningCorrect,
    isMeaningAnswerCorrect,
    normalizeMeaningText,
} = require('../meaning-review');

test('normalizes punctuation and whitespace in Chinese meaning answers', () => {
    assert.equal(normalizeMeaningText(' 晋升； 提升。'), '晋升提升');
});

test('accepts a Chinese answer that matches one listed sense', () => {
    assert.equal(isMeaningAnswerCorrect('升职', '晋升；升职；提升'), true);
});

test('rejects an unrelated Chinese answer', () => {
    assert.equal(isMeaningAnswerCorrect('苹果', '晋升；提升'), false);
});

test('rejects a single-character fragment of a longer Chinese meaning', () => {
    assert.equal(isMeaningAnswerCorrect('小', '学生，尤指小学生。'), false);
});

test('accepts an exact one-character Chinese meaning', () => {
    assert.equal(isMeaningAnswerCorrect('光', '光'), true);
});

test('accepts a concise canonical Chinese translation for a long explanatory meaning', () => {
    assert.equal(
        isMeaningAnswerCorrect(
            '灵魂伴侣',
            '一个人，尤其是浪漫伴侣，与之有着异常或独特的契合度，或有着特殊的、几乎是精神层面的联系。'
        ),
        true
    );
});

test('evaluateMeaningAnswer uses fast-path without calling judge on exact or rule match', async () => {
    let calls = 0;
    const result = await evaluateMeaningAnswer({
        word: 'promote',
        answer: '升职',
        expectedMeaning: '晋升；升职；提升',
        judgeMeaning: async () => {
            calls++;
            return false;
        },
    });
    assert.equal(result, true);
    assert.equal(calls, 0);
});

test('evaluateMeaningAnswer skips judge for empty answers', async () => {
    let calls = 0;
    const result = await evaluateMeaningAnswer({
        word: 'poetry',
        answer: '   ',
        expectedMeaning: '诗歌',
        judgeMeaning: async () => {
            calls++;
            return true;
        },
    });
    assert.equal(result, false);
    assert.equal(calls, 0);
});

test('evaluateMeaningAnswer accepts valid single-character translation via semantic judge', async () => {
    let seen = null;
    const result = await evaluateMeaningAnswer({
        word: 'poetry',
        answer: '诗',
        expectedMeaning: '诗歌',
        judgeMeaning: async input => {
            seen = input;
            return true;
        },
    });
    assert.equal(result, true);
    assert.deepEqual(seen, { word: 'poetry', answer: '诗', expectedMeaning: '诗歌' });
});

test('evaluateMeaningAnswer falls back to false when semantic judge throws or returns null', async () => {
    const onThrow = await evaluateMeaningAnswer({
        word: 'poetry',
        answer: '诗',
        expectedMeaning: '诗歌',
        judgeMeaning: async () => {
            throw new Error('network down');
        },
    });
    const onNull = await evaluateMeaningAnswer({
        word: 'poetry',
        answer: '诗',
        expectedMeaning: '诗歌',
        judgeMeaning: async () => null,
    });
    assert.equal(onThrow, false);
    assert.equal(onNull, false);
});

test('evaluateMeaningAnswer caches MiniMax semantic judge results and handles provider failure', async () => {
    const previousFetch = global.fetch;
    const previousKey = process.env.MINIMAX_API_KEY;
    const previousModel = process.env.MINIMAX_MODEL;
    let fetchCalls = 0;
    process.env.MINIMAX_API_KEY = 'test-key';
    process.env.MINIMAX_MODEL = 'MiniMax-M3';
    global.fetch = async (_url, options) => {
        fetchCalls++;
        const body = JSON.parse(options.body);
        assert.equal(body.model, 'MiniMax-M3');
        assert.deepEqual(body.thinking, { type: 'disabled' });
        return {
            ok: true,
            status: 200,
            json: async () => ({
                choices: [{ message: { content: '{"correct": true}' } }],
            }),
        };
    };
    try {
        const first = await evaluateMeaningAnswer({
            word: 'poetry',
            answer: '诗',
            expectedMeaning: '诗歌',
        });
        const second = await evaluateMeaningAnswer({
            word: 'poetry',
            answer: '诗',
            expectedMeaning: '诗歌',
        });
        assert.equal(first, true);
        assert.equal(second, true);
        assert.equal(fetchCalls, 1);

        global.fetch = async () => ({
            ok: false,
            status: 429,
            json: async () => ({ base_resp: { status_code: 2062 } }),
        });
        const rateLimited = await evaluateMeaningAnswer({
            word: 'happy',
            answer: '开心',
            expectedMeaning: '高兴的',
        });
        assert.equal(rateLimited, false);
    } finally {
        global.fetch = previousFetch;
        if (previousKey === undefined) delete process.env.MINIMAX_API_KEY;
        else process.env.MINIMAX_API_KEY = previousKey;
        if (previousModel === undefined) delete process.env.MINIMAX_MODEL;
        else process.env.MINIMAX_MODEL = previousModel;
    }
});

test('evaluateMultiMeaningCorrect falls back to semantic judge for missed senses', async () => {
    const result = await evaluateMultiMeaningCorrect({
        word: 'poetry',
        submittedTexts: ['诗歌集', '诗'],
        expectedMeanings: ['诗', '诗歌'],
        judgeMeaning: async ({ answer, expectedMeaning }) =>
            (answer === '诗' && expectedMeaning === '诗歌') ||
            (answer === '诗歌集' && expectedMeaning === '诗'),
    });
    assert.equal(result, true);
});

test('accepts multi-meaning answers written in reverse order regardless of separator', async () => {
    assert.equal(isMeaningAnswerCorrect('装配；集会', '集会；装配'), true);
    assert.equal(isMeaningAnswerCorrect('装配 集会', '集会 装配'), true);
    assert.equal(isMeaningAnswerCorrect('装配；集会', '1. 集会 2. 装配'), true);
    assert.equal(isMeaningAnswerCorrect('装配；集会', 'n. 集会；装配'), true);
    assert.equal(
        await evaluateMultiMeaningCorrect({
            word: 'assembly',
            submittedTexts: ['装配', '集会'],
            expectedMeanings: ['集会', '装配'],
        }),
        true
    );
    assert.equal(
        await evaluateMultiMeaningCorrect({
            word: 'assembly',
            submittedTexts: ['装配；集会'],
            expectedMeanings: ['集会', '装配'],
        }),
        true
    );
});
