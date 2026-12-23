'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSupabaseDataAdapter } = require('../supabase-data');
const {
    generateQuizWithDataSource,
    getChallengeCandidatesWithDataSource,
} = require('../quiz-adapter');
const { attestRow } = require('./current-policy-fixture');

const MIDDLE = '中学';
const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const OLD_ENTERED_AT = new Date(NOW - 72 * 60 * 60 * 1000).toISOString();

function createRecordingSupabaseClient(seed = {}) {
    const db = {
        users: [],
        words: [],
        assessments: [],
        question_cache: [],
        question_generation_jobs: [],
        quiz_display_events: [],
        ...seed,
    };
    const reads = [];

    function projectRow(row, selectColumns) {
        if (!selectColumns || selectColumns.trim() === '*') return { ...row };
        const projected = {};
        for (const rawCol of selectColumns.split(',')) {
            const col = rawCol.trim();
            if (col && Object.prototype.hasOwnProperty.call(row, col)) {
                projected[col] = row[col];
            }
        }
        return projected;
    }

    function matches(row, filters) {
        return filters.every(f => {
            if (f.type === 'eq') return row[f.column] === f.value;
            if (f.type === 'neq') return row[f.column] !== f.value;
            if (f.type === 'in') return f.values.includes(row[f.column]);
            if (f.type === 'is') return (row[f.column] ?? null) === f.value;
            return true;
        });
    }

    return {
        reads,
        db,
        async rpc() { return { data: [], error: null }; },
        from(table) {
            const state = { table, selectColumns: '*', filters: [], orders: [] };
            const query = {
                select(columns = '*') { state.selectColumns = columns; return query; },
                eq(column, value) { state.filters.push({ type: 'eq', column, value }); return query; },
                neq(column, value) { state.filters.push({ type: 'neq', column, value }); return query; },
                in(column, values) { state.filters.push({ type: 'in', column, values }); return query; },
                is(column, value) { state.filters.push({ type: 'is', column, value }); return query; },
                order(column, opts = {}) { state.orders.push({ column, ascending: opts.ascending !== false }); return query; },
                range(from, to) {
                    const matched = (db[table] || []).filter(r => matches(r, state.filters));
                    const sliced = matched.slice(from, to + 1).map(r => projectRow(r, state.selectColumns));
                    reads.push({
                        table,
                        selectColumns: state.selectColumns,
                        filters: state.filters.map(f => ({ ...f })),
                        returnedCount: sliced.length,
                    });
                    return Promise.resolve({ data: sliced, error: null });
                },
                maybeSingle() {
                    const matched = (db[table] || []).filter(r => matches(r, state.filters));
                    const first = matched[0] ? projectRow(matched[0], state.selectColumns) : null;
                    reads.push({
                        table,
                        selectColumns: state.selectColumns,
                        filters: state.filters.map(f => ({ ...f })),
                        returnedCount: first ? 1 : 0,
                    });
                    return Promise.resolve({ data: first, error: null });
                },
            };
            return query;
        },
    };
}

function makeApprovedCacheRow({ id, userId, wordId, sourceWordRecordId = wordId, word, slot, stem, cacheState = 'active' }) {
    const options = slot === 2
        ? [`A. ${word}`, 'B. window', 'C. bottle', 'D. mirror']
        : [`A. ${word}`, 'B. table', 'C. chair', 'D. pencil'];
    const optionMeanings = slot === 2
        ? ['目标释义', '窗户', '瓶子', '镜子']
        : ['目标释义', '桌子', '椅子', '铅笔'];
    return attestRow({
        id,
        user_id: userId,
        word_id: wordId,
        source_word_record_id: sourceWordRecordId,
        level: MIDDLE,
        round_type: 'primary',
        quality_status: 'ready',
        cache_state: cacheState,
        available_from: cacheState === 'reserved_next_day' ? OLD_ENTERED_AT : null,
        variant_slot: slot,
        question_type: '1',
        question_fingerprint: `fp-${id}`,
        question_text: stem,
        context_zh: '这是一个完整的中文例句翻译用于测试题目就绪状态。',
        options,
        answer: 'A',
        option_meanings: optionMeanings,
        correct_meaning: '目标释义',
        used_count: 0,
        generated_at: OLD_ENTERED_AT,
    }, word);
}

test('getQuestionCache and getQuestionCacheStatus exclude retired cache rows at query time', async () => {
    const validWords = ['garden', 'bridge', 'market', 'museum', 'planet', 'forest', 'island', 'castle', 'harbor', 'valley'];
    const words = validWords.map((spelling, i) => ({
        id: `word-${i}`,
        feishu_record_id: `rec-word-${i}`,
        user_id: 'u-1',
        word: spelling,
        meaning_en: `meaning ${i}`,
        meaning_zh: `释义${i}`,
        level: MIDDLE,
        mastery_status: 'consolidating',
        entered_at: OLD_ENTERED_AT,
        deleted_at: null,
    }));

    const activeCache = words.flatMap((w, idx) => [
        makeApprovedCacheRow({
            id: `active-${w.id}-1`, userId: 'u-1', wordId: w.id, sourceWordRecordId: w.feishu_record_id, word: w.word, slot: 1,
            stem: `In chapter ${idx + 1} the guide walked toward the quiet _____.`, cacheState: 'active',
        }),
        makeApprovedCacheRow({
            id: `active-${w.id}-2`, userId: 'u-1', wordId: w.id, sourceWordRecordId: w.feishu_record_id, word: w.word, slot: 2,
            stem: `During afternoon trip ${idx + 1} students sketched the distant _____.`, cacheState: 'reserved_next_day',
        }),
    ]);
    const retiredCache = Array.from({ length: 120 }, (_, i) => makeApprovedCacheRow({
        id: `retired-${i}`,
        userId: 'u-1',
        wordId: words[i % words.length].id,
        word: words[i % words.length].word,
        slot: 1,
        stem: `Retired historical sentence ${i} with _____.`,
        cacheState: 'retired',
    }));

    const client = createRecordingSupabaseClient({
        users: [{ id: 'u-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words,
        question_cache: [...retiredCache, ...activeCache],
    });
    const adapter = createSupabaseDataAdapter(client);

    const rows = await adapter.getQuestionCache('qiuqiu', MIDDLE, 'primary');
    assert.equal(rows.length, 20);
    const cacheRead = client.reads.find(r => r.table === 'question_cache');
    assert.ok(cacheRead, 'question_cache query recorded');
    assert.equal(cacheRead.returnedCount, 20, 'retired rows must not be fetched from question_cache');

    client.reads.length = 0;
    const status = await adapter.getQuestionCacheStatus('qiuqiu');
    assert.equal(status.eligibleReadyMeanings, 10);
    const statusCacheRead = client.reads.find(r => r.table === 'question_cache');
    assert.equal(statusCacheRead.returnedCount, 20, 'status query must not transfer retired cache rows');
    assert.equal(
        client.reads.filter(r => r.table === 'users').length,
        1,
        'getQuestionCacheStatus should look up the user row once'
    );
});

test('quiz assessments query projects narrow columns without teaching_analysis while history keeps full snapshots', async () => {
    const heavyAnalysis = { schemaVersion: 1, clue: 'heavy payload '.repeat(50) };
    const client = createRecordingSupabaseClient({
        users: [{ id: 'u-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [{
            id: 'word-1', feishu_record_id: 'word-1', user_id: 'u-1', word: 'library',
            meaning_zh: '图书馆', mastery_status: 'consolidating', entered_at: OLD_ENTERED_AT, deleted_at: null,
        }],
        assessments: [{
            id: 'a-1',
            user_id: 'u-1',
            word_id: 'word-1',
            source_word_record_id: 'word-1',
            test_id: 'real-prev-1',
            assessment_kind: 'context_evidence',
            is_real_assessment: true,
            assessed_at: new Date(NOW - 48 * 60 * 60 * 1000).toISOString(),
            question_type: '1',
            level: MIDDLE,
            word_snapshot: 'library',
            question_text: 'We borrowed books from the _____ yesterday.',
            context_zh: '昨天我们从图书馆借了书。',
            options: ['A. library', 'B. desk', 'C. chair', 'D. lamp'],
            option_meanings: ['图书馆', '书桌', '椅子', '台灯'],
            teaching_analysis: heavyAnalysis,
            correct_answer: 'A',
            submitted_answer: 'B|sure',
            answer_confidence: 'sure',
            is_correct: 'wrong',
            source: 'question_cache',
        }],
    });
    const adapter = createSupabaseDataAdapter(client);

    const quizAssessments = await adapter.getQuizAssessmentsForUser('qiuqiu');
    assert.equal(quizAssessments.length, 1);
    const assessmentRead = client.reads.find(r => r.table === 'assessments');
    assert.notEqual(assessmentRead.selectColumns.trim(), '*');
    for (const excluded of ['teaching_analysis', 'options', 'option_meanings', 'context_zh']) {
        assert.equal(
            assessmentRead.selectColumns.split(',').map(s => s.trim()).includes(excluded),
            false,
            `quiz assessment projection must omit ${excluded}`
        );
    }
    assert.equal(Object.hasOwn(quizAssessments[0], 'teaching_analysis'), false);

    // History still reads full teaching_analysis snapshot via getAssessmentsForUser
    const history = await adapter.getQuizHistory('qiuqiu', 'real');
    assert.deepEqual(history[0].questions[0].teachingAnalysis, heavyAnalysis);
});

test('random challenge generation and candidate lookup reuse preloaded user and active words without redundant queries', async () => {
    const words = Array.from({ length: 110 }, (_, i) => ({
        id: `word-${i}`,
        feishu_record_id: `rec-word-${i}`,
        user_id: 'u-1',
        word: `vocab${String(i).padStart(3, '0')}`,
        meaning_en: `definition ${i}`,
        meaning_zh: `词义${i}`,
        level: MIDDLE,
        mastery_status: 'consolidating',
        entered_at: OLD_ENTERED_AT,
        deleted_at: null,
        selected_sense_flow: true,
    }));
    // Replace fake non-lexicon words with valid English words for strict option surface checks
    const baseWords = ['garden', 'bridge', 'market', 'museum', 'planet', 'forest', 'island', 'castle', 'harbor', 'valley', 'desert', 'temple'];
    words.forEach((w, idx) => {
        w.word = baseWords[idx % baseWords.length];
    });

    const questionCache = words.slice(0, 12).flatMap((w, idx) => [
        makeApprovedCacheRow({
            id: `c-${idx}-1`, userId: 'u-1', wordId: w.id, sourceWordRecordId: w.feishu_record_id, word: w.word, slot: 1,
            stem: `In lesson ${idx + 1} they visited the old _____ before noon.`,
        }),
        makeApprovedCacheRow({
            id: `c-${idx}-2`, userId: 'u-1', wordId: w.id, sourceWordRecordId: w.feishu_record_id, word: w.word, slot: 2,
            stem: `During trip ${idx + 1} everyone photographed the famous _____ together.`,
        }),
    ]);

    const client = createRecordingSupabaseClient({
        users: [{ id: 'u-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words,
        question_cache: questionCache,
        assessments: [],
        quiz_display_events: [],
    });
    const adapter = createSupabaseDataAdapter(client);

    const quiz = await generateQuizWithDataSource({
        username: 'qiuqiu',
        level: MIDDLE,
        mode: 'real',
        roundType: 'primary',
        limit: 10,
        now: NOW,
        dataSource: adapter,
        selection: { mode: 'random', meaningIds: [] },
    });

    assert.equal(quiz.questions.length, 10);
    assert.equal(quiz.questions.every(q => Boolean(q.word && q.meaningId && q.teachingAnalysis)), true);
    assert.equal(
        client.reads.filter(r => r.table === 'users').length,
        1,
        'generateQuizWithDataSource should query users once'
    );
    assert.equal(
        client.reads.filter(r => r.table === 'words').length,
        1,
        'generateQuizWithDataSource should reuse loaded words instead of batched getWordsById queries'
    );

    client.reads.length = 0;
    const candidates = await getChallengeCandidatesWithDataSource({
        username: 'qiuqiu',
        dataSource: adapter,
        now: NOW,
        mode: 'real',
    });
    assert.equal(candidates.retest.readyCount, 10);
    assert.equal(
        client.reads.filter(r => r.table === 'users').length,
        1,
        'getChallengeCandidatesWithDataSource should query users once'
    );
    assert.equal(
        client.reads.filter(r => r.table === 'words').length,
        1,
        'getChallengeCandidatesWithDataSource should reuse loaded words instead of batched getWordsById queries'
    );
});

test('dataSource.generateQuiz overlaps learning-settings lookup with active formal challenge check', async () => {
    const path = require('node:path');
    const dataSourcePath = path.join(__dirname, '..', 'data-source.js');
    const supabaseDataPath = path.join(__dirname, '..', 'supabase-data.js');
    const savedDataSource = require.cache[dataSourcePath];
    const savedSupabaseData = require.cache[supabaseDataPath];

    const events = [];
    let releaseSettings;
    const settingsGate = new Promise(resolve => { releaseSettings = resolve; });
    const resumableQuestions = Array.from({ length: 10 }, (_, idx) => ({
        id: `q-${idx}`,
        ordinal: idx + 1,
        meaningId: `m-${idx}`,
        cacheRecordId: `c-${idx}`,
        word: `word${idx}`,
        type: 1,
        context: `Sentence ${idx} with _____.`,
        stem: `Sentence ${idx} with _____.`,
        contextCN: '完整中文翻译句子用于恢复测验。',
        options: [`A. word${idx}`, 'B. table', 'C. chair', 'D. lamp'],
        optionMeanings: ['词义', '桌子', '椅子', '台灯'],
        correctMeaning: '词义',
        answer: 'A',
        correctAnswer: 'A',
        questionFingerprint: `fp-${idx}`,
        aiAuditStatus: 'approved',
        source: 'question_cache',
    }));

    try {
        delete require.cache[dataSourcePath];
        require.cache[supabaseDataPath] = {
            id: supabaseDataPath,
            filename: supabaseDataPath,
            loaded: true,
            exports: {
                registerUser: async () => ({}),
                loginUser: async () => ({}),
                verifyParentLogin: async () => ({}),
                setParentCredentials: async () => ({}),
                initializeParentCredentials: async () => ({}),
                getParentCredentialStatus: async () => ({}),
                resetChildPassword: async () => ({}),
                getAllUsers: async () => [],
                getReviewWords: async () => [],
                markWordForReview: async () => ({}),
                clearWordReview: async () => ({}),
                deleteUserTestData: async () => ({}),
                backfillTranslations: async () => ({}),
                getUserLearningSettings: async () => {
                    events.push('settings:start');
                    await settingsGate;
                    events.push('settings:end');
                    return { learningLevel: MIDDLE };
                },
                getActiveFormalQuizChallenge: async () => {
                    events.push('activeChallenge:start');
                    return {
                        id: 'ch-1',
                        challenge_id: 'ch-1',
                        test_id: 'real-active-1',
                        mode: 'real',
                        level: MIDDLE,
                        status: 'active',
                        questions: resumableQuestions,
                        progress: { currentQuestion: 0, answers: [], revision: 0 },
                    };
                },
            },
        };
        const ds = require(dataSourcePath);
        const pendingQuiz = ds.generateQuiz('qiuqiu', null, 'real', { mode: 'random', meaningIds: [] });
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(
            events,
            ['settings:start', 'activeChallenge:start'],
            'active challenge check must start without waiting for learning settings round-trip'
        );
        releaseSettings();
        const resumed = await pendingQuiz;
        assert.equal(resumed.testId, 'real-active-1');
    } finally {
        releaseSettings();
        if (savedDataSource) require.cache[dataSourcePath] = savedDataSource;
        else delete require.cache[dataSourcePath];
        if (savedSupabaseData) require.cache[supabaseDataPath] = savedSupabaseData;
        else delete require.cache[supabaseDataPath];
    }
});

