'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { getQuestionQualityIssues, isQuestionQualityAcceptable } = require('../question-quality');
const { selectContextualDistractors } = require('../generate-distractors');
const { buildStemReviewPrompt, buildSemanticAuditPrompt, auditStem, auditOptions } = require('../question-semantic-audit');
const { generateReplacementContextWithAI, buildCacheQuestionRowsForWord } = require('../supabase-data');
const { getMiniMaxSettings, buildMiniMaxRequestBody } = require('../minimax-settings');

function q(overrides = {}) {
    return {
        type: 1,
        level: '高中',
        word: 'loyalty',
        context: 'Even when offered gold and high positions, the soldiers refused to betray their captain, showing their _____ to him.',
        options: ['A. gratitude', 'B. indifference', 'C. loyalty', 'D. sympathy'],
        answer: 'C',
        correctMeaning: '忠诚',
        optionMeanings: ['感激', '冷漠', '忠诚', '同情'],
        ...overrides,
    };
}

test('rejects screenshot-style cognate and inflection leaks anywhere in the stem', () => {
    const cases = [
        {
            name: 'loyalty with loyal before blank',
            item: q({
                word: 'loyalty',
                context: 'The two soldiers remained loyal to their captain even when the enemy offered them gold and high positions, showing their _____ to him.',
                options: ['A. irrelevant', 'B. envy', 'C. loyalty', 'D. fancy'],
                answer: 'C',
                correctMeaning: '忠诚',
            }),
            expectedIssue: 'cognate_revealed_in_stem',
        },
        {
            name: 'photographer with photographers after blank',
            item: q({
                level: '中学',
                word: 'photographer',
                context: "The local newspaper hired a _____ to take photos for its sports club. A farmer and two doctors also attend the club's weekly meetings, but they do not work as photographers.",
                options: ['A. photographer', 'B. driver', 'C. painter', 'D. cook'],
                answer: 'A',
                correctMeaning: '摄影师',
            }),
            expectedIssue: 'answer_revealed_in_stem',
        },
        {
            name: 'find with irregular past found after blank',
            item: q({
                level: '小学',
                word: 'find',
                context: 'I lost my blue pencil at school. At first, I could not _____ it, but my friend found it under a desk and gave it back to me.',
                options: ['A. find', 'B. keep', 'C. drop', 'D. draw'],
                answer: 'A',
                correctMeaning: '找到',
            }),
            expectedIssue: 'answer_revealed_in_stem',
        },
        {
            name: 'course with plural courses after blank',
            item: q({
                word: 'course',
                context: 'The _____ of the river changed suddenly, and the fields were flooded. This was one of the courses that led to the disaster.',
                options: ['A. course', 'B. level', 'C. noise', 'D. edge'],
                answer: 'A',
                correctMeaning: '航道；河道',
            }),
            expectedIssue: 'answer_revealed_in_stem',
        },
        {
            name: 'vanish with vanished after blank',
            item: q({
                level: '小学',
                word: 'vanish',
                context: 'At noon, the dark cloud moved away, and the sun began to _____ from view behind the mountain. It vanished so quickly that nobody had time to take a photo.',
                options: ['A. vanish', 'B. stay', 'C. grow', 'D. rest'],
                answer: 'A',
                correctMeaning: '消失',
            }),
            expectedIssue: 'answer_revealed_in_stem',
        },
        {
            name: 'toast with toaster before blank',
            item: q({
                word: 'toast',
                context: 'For breakfast, Mum put a slice of bread in the toaster. When it popped up, she spread butter over the _____ and served it with eggs.',
                options: ['A. toast', 'B. soup', 'C. salad', 'D. juice'],
                answer: 'A',
                correctMeaning: '烤面包',
            }),
            expectedIssue: 'cognate_revealed_in_stem',
        },
        {
            name: 'gymnast with gymnastics after blank',
            item: q({
                word: 'gymnast',
                context: 'At the sports day, the _____ performed flips, jumps, and balances on the uneven bars in the gymnastics competition.',
                options: ['A. gymnast', 'B. singer', 'C. swimmer', 'D. speaker'],
                answer: 'A',
                correctMeaning: '体操运动员',
            }),
            expectedIssue: 'cognate_revealed_in_stem',
        },
        {
            name: 'skinny with skin after blank',
            item: q({
                level: '中学',
                word: 'skinny',
                context: 'The little dog was so _____ that its bones could be counted through the skin.',
                options: ['A. skinny', 'B. noisy', 'C. brave', 'D. tidy'],
                answer: 'A',
                correctMeaning: '极瘦的',
            }),
            expectedIssue: 'cognate_revealed_in_stem',
        },
        {
            name: 'parliamentary with Parliament before blank',
            item: q({
                word: 'parliamentary',
                context: 'Members of Parliament form _____ committees to examine proposed laws and report their findings to the full legislature.',
                options: ['A. parliamentary', 'B. commercial', 'C. medical', 'D. seasonal'],
                answer: 'A',
                correctMeaning: '议会的',
            }),
            expectedIssue: 'cognate_revealed_in_stem',
        },
        {
            name: 'pincushion with cushion compound leak',
            item: q({
                word: 'pincushion',
                context: 'Grandmother kept every sewing needle in the _____, a small soft cushion made for holding needles safely while she worked on the cloth.',
                options: ['A. pincushion', 'B. suitcase', 'C. locker', 'D. basket'],
                answer: 'A',
                correctMeaning: '针垫',
            }),
            expectedIssue: 'cognate_revealed_in_stem',
        },
        {
            name: 'toothbrush with toothpaste compound leak',
            item: q({
                word: 'toothbrush',
                context: 'Before going to bed, Leo put toothpaste on the _____ and brushed his teeth with it.',
                options: ['A. toothbrush', 'B. napkin', 'C. pillow', 'D. folder'],
                answer: 'A',
                correctMeaning: '牙刷',
            }),
            expectedIssue: 'cognate_revealed_in_stem',
        },
        {
            name: 'irregular cognate decision with decide in stem',
            item: q({
                level: '中学',
                word: 'decision',
                context: 'She had to decide quickly, and her final _____ surprised the whole team.',
                options: ['A. decision', 'B. promise', 'C. hobby', 'D. journey'],
                answer: 'A',
                correctMeaning: '决定',
            }),
            expectedIssue: 'cognate_revealed_in_stem',
        },
    ];

    for (const tc of cases) {
        const issues = getQuestionQualityIssues(tc.item);
        assert.equal(isQuestionQualityAcceptable(tc.item), false, tc.name);
        assert.ok(issues.includes(tc.expectedIssue), `${tc.name} got issues=${issues.join(',')}`);
    }
});

test('does not false-positive on coincidental substrings or clean stems', () => {
    const cleanCases = [
        q(),
        q({
            level: '小学',
            word: 'weight',
            context: 'The bag is too heavy for me to lift. I checked its _____ at the shop, and it was almost eight kilograms.',
            options: ['A. weight', 'B. color', 'C. price', 'D. shape'],
            answer: 'A',
            correctMeaning: '重量',
        }),
        q({
            level: '中学',
            word: 'artist',
            context: 'She painted a calm mountain scene for the school show, and everyone admired the _____ for her patience.',
            options: ['A. artist', 'B. driver', 'C. pilot', 'D. baker'],
            answer: 'A',
            correctMeaning: '艺术家',
        }),
    ];

    for (const item of cleanCases) {
        assert.deepEqual(getQuestionQualityIssues(item), [], item.word);
    }
});

test('rejects misspelled, invented, concatenated, and stray single-letter distractors', async () => {
    const badDistractorQuestions = [
        q({
            level: '中学',
            word: 'spot',
            context: 'The dog has a black _____ on its white back near the tail.',
            options: ['A. spot', 'B. dentry', 'C. stripe', 'D. scar'],
            answer: 'A',
            correctMeaning: '斑点',
        }),
        q({
            context: 'Even under intense pressure, the two soldiers stayed faithful, showing their _____ to him.',
            options: ['A. irrelevent', 'B. envy', 'C. loyalty', 'D. fancy'],
            answer: 'C',
        }),
        q({
            level: '中学',
            word: 'comedy',
            context: 'Her family watched a _____ every evening after dinner to relax and laugh together.',
            options: ['A. comedy', 'B. soapopera', 'C. concert', 'D. lecture'],
            answer: 'A',
            correctMeaning: '喜剧',
        }),
        q({
            options: ['A. gratitude', 'B. b', 'C. loyalty', 'D. sympathy'],
            answer: 'C',
        }),
    ];

    for (const item of badDistractorQuestions) {
        const issues = getQuestionQualityIssues(item);
        assert.ok(issues.includes('invalid_distractor_spelling'), `expected invalid_distractor_spelling in ${issues.join(',')}`);
    }

    const rejected = await selectContextualDistractors({
        word: 'spot',
        meaning: '斑点',
        level: '中学',
        context: 'The dog has a black _____ on its white back near the tail.',
        callLLM: async () => JSON.stringify({ distractors: ['dentry', 'stripe', 'mark'] }),
    });
    assert.equal(rejected, null);

    const acceptedValid = await selectContextualDistractors({
        word: 'frustratingly',
        meaning: '令人沮丧地',
        level: '高中',
        context: '_____, the staff still had to copy every page by hand.',
        callLLM: async () => JSON.stringify({ distractors: ['attributably', 'occasionally', 'consequently'] }),
    });
    assert.deepEqual(acceptedValid, ['attributably', 'occasionally', 'consequently']);
});

test('rejects partial multi-word phrase blanking and enforces full phrase targets', async () => {
    const partial = q({
        word: 'carry the banner',
        context: 'The workers lifted the heavy pole onto their shoulders and _____ the banner during the opening ceremony.',
        options: ['A. carried', 'B. dropped', 'C. folded', 'D. painted'],
        answer: 'A',
        correctMeaning: '扛旗',
    });
    assert.ok(getQuestionQualityIssues(partial).includes('partial_phrase_blanking'));

    const prevFetch = global.fetch;
    const prevKey = process.env.MINIMAX_API_KEY;
    process.env.MINIMAX_API_KEY = 'test-only';
    global.fetch = async () => ({
        ok: true,
        json: async () => ({
            choices: [{
                message: {
                    content: JSON.stringify({
                        context: 'At the ceremony, two workers __TARGET__ the banner across the square.',
                        targetForm: 'carried',
                        targetLemma: 'carry the banner',
                        targetPartOfSpeech: 'verb',
                    }),
                },
            }],
        }),
    });
    try {
        const generated = await generateReplacementContextWithAI('carry the banner', '扛旗', '高中', '');
        assert.equal(generated, '');
    } finally {
        global.fetch = prevFetch;
        if (prevKey === undefined) delete process.env.MINIMAX_API_KEY;
        else process.env.MINIMAX_API_KEY = prevKey;
    }
});

test('auditStem and auditOptions deterministically reject leaks and misspelled options even if model passes them', async () => {
    const leakyStemInput = {
        word: 'loyalty',
        targetMeaning: '忠诚',
        level: '高中',
        context: 'The two soldiers remained loyal to their captain, showing their _____ to him.',
        targetForm: 'loyalty',
    };
    const stemResult = await auditStem(leakyStemInput, {
        callModel: async () => {
            assert.fail('deterministic leak check should fail before calling model');
        },
    });
    assert.equal(stemResult.approved, false);
    assert.equal(stemResult.code, 'surface_context');

    const badOptionResult = await auditOptions({
        word: 'spot',
        targetMeaning: '斑点',
        level: '中学',
        context: 'The dog has a black _____ on its white back near the tail.',
        options: ['A. spot', 'B. dentry', 'C. stripe', 'D. mark'],
        answer: 'A',
        requireContentReview: true,
    }, {
        callModel: async () => {
            assert.fail('deterministic distractor spelling check should fail before calling model');
        },
    });
    assert.equal(badOptionResult.approved, false);
    assert.equal(badOptionResult.code, 'surface_distractors');
});

test('prompts instruct anti-cognate-leak and strict spelling, and MiniMax supports stage-aware audit routing', () => {
    const stemPrompt = buildStemReviewPrompt({
        word: 'loyalty',
        targetMeaning: '忠诚',
        level: '高中',
        context: 'They stood by their captain, showing their _____ to him.',
        targetForm: 'loyalty',
    });
    assert.match(stemPrompt, /same-root|cognate|derivational/i);

    const optPrompt = buildSemanticAuditPrompt({
        level: '高中',
        context: 'They stood by their captain, showing their _____ to him.',
        options: ['A. loyalty', 'B. envy', 'C. fancy', 'D. gratitude'],
    });
    assert.match(optPrompt, /misspelled|missing-space|invented/i);

    const env = {
        MINIMAX_MODEL: 'MiniMax-M3',
        MINIMAX_AUDIT_MODEL: 'MiniMax-M3-Pro',
        MINIMAX_AUDIT_THINKING: 'enabled',
    };
    assert.equal(getMiniMaxSettings(env, { stage: 'context_generation' }).model, 'MiniMax-M3');
    assert.equal(getMiniMaxSettings(env, { stage: 'stem_review' }).model, 'MiniMax-M3-Pro');
    assert.deepEqual(buildMiniMaxRequestBody('p', env, { stage: 'context_generation' }).thinking, { type: 'disabled' });
    assert.equal(buildMiniMaxRequestBody('p', { MINIMAX_MODEL: 'MiniMax-M3', MINIMAX_AUDIT_THINKING: 'enabled' }, { stage: 'stem_review' }).thinking, undefined);
});
