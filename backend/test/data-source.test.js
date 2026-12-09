const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const BACKEND_DIR = path.join(__dirname, '..');
const DATA_SOURCE_PATH = path.join(BACKEND_DIR, 'data-source.js');
const SUPABASE_DATA_PATH = path.join(BACKEND_DIR, 'supabase-data.js');
const FEISHU_PATH = path.join(BACKEND_DIR, 'feishu.js');
const CONFIG_PATH = path.join(BACKEND_DIR, 'config.js');

function clearBackendModules() {
    for (const key of Object.keys(require.cache)) {
        if (key.startsWith(BACKEND_DIR)) delete require.cache[key];
    }
}

function loadDataSource({ envValue, cacheSource, nodeEnv, supabaseExports = {}, feishuExports = {}, rejectFeishuAccess = false } = {}) {
    clearBackendModules();
    const previous = process.env.DATA_SOURCE;
    const previousCacheSource = process.env.WORDBOT_CACHE_SOURCE;
    const previousNodeEnv = process.env.NODE_ENV;
    if (cacheSource === undefined) {
        delete process.env.WORDBOT_CACHE_SOURCE;
    } else {
        process.env.WORDBOT_CACHE_SOURCE = cacheSource;
    }
    if (envValue === undefined) {
        delete process.env.DATA_SOURCE;
    } else {
        process.env.DATA_SOURCE = envValue;
    }
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
    require.cache[SUPABASE_DATA_PATH] = {
        id: SUPABASE_DATA_PATH,
        filename: SUPABASE_DATA_PATH,
        loaded: true,
        exports: {
            name: 'supabase',
            registerUser: async input => ({ source: 'supabase-register', input }),
            loginUser: async input => ({ source: 'supabase-login', input }),
            verifyParentLogin: async input => ({ source: 'supabase-parent-login', input }),
            setParentCredentials: async input => ({ source: 'supabase-parent-setup', input }),
            initializeParentCredentials: async input => ({ source: 'supabase-parent-initialize', input }),
            getParentCredentialStatus: async username => ({ hasParentCredentials: username === 'configured-parent' }),
            resetChildPassword: async input => ({ source: 'supabase-child-reset', input }),
            getAllUsers: async () => ['supabase-user'],
            getReviewWords: async username => [{ source: 'supabase-review', username }],
            markWordForReview: async (...args) => ({ source: 'supabase-review-mark', args }),
            clearWordReview: async (...args) => ({ source: 'supabase-review-clear', args }),
            deleteUserTestData: async (...args) => ({ source: 'supabase-cleanup', args }),
            backfillTranslations: async (...args) => ({ source: 'supabase-backfill', args }),
            getUserByUsername: async username => ({ source: 'supabase', username }),
            getWordsForUser: async username => [{ source: 'supabase', username }],
            getAssessmentsForUser: async username => [{ source: 'supabase', username }],
            getQuestionCache: async username => [{ source: 'supabase', username }],
            submitAssessment: async input => ({ source: 'supabase', input }),
            updateWordMastery: async (...args) => ({ source: 'supabase', args }),
            incrementCacheUsedCount: async cacheId => ({ source: 'supabase', cacheId }),
            addWord: async input => ({ source: 'supabase', input }),
            deleteWord: async (...args) => ({ source: 'supabase-delete', args }),
            updateMultiDefinition: async (...args) => ({ source: 'supabase-multi', args }),
            validateWords: async (...args) => ({ source: 'supabase-validate', args }),
            ...supabaseExports,
        },
    };
    const feishuModule = {
        name: 'feishu',
        getRecords: async () => [],
        getQuestionCache: async username => [{ source: 'feishu', username }],
        generateQuiz: async (...args) => ({ source: 'feishu-generate', args }),
        submitAnswers: async (...args) => ({ source: 'feishu-submit', args }),
        addWord: async (...args) => ({ source: 'feishu-add', args }),
        ...feishuExports,
    };
    require.cache[FEISHU_PATH] = {
        id: FEISHU_PATH,
        filename: FEISHU_PATH,
        loaded: true,
        exports: rejectFeishuAccess
            ? new Proxy(feishuModule, {
                ownKeys() { throw new Error('FEISHU_MODULE_ACCESSED_IN_SUPABASE_MODE'); },
            })
            : feishuModule,
    };
    require.cache[CONFIG_PATH] = {
        id: CONFIG_PATH,
        filename: CONFIG_PATH,
        loaded: true,
        exports: {
            WORD_TABLE: { tableName: 'words' },
            TEST_TABLE: { tableName: 'assessments' },
            STATS_TABLE: { tableName: 'users' },
            QUESTION_CACHE_TABLE: { tableName: 'question_cache' },
            OPTION_IDS: { IS_CORRECT: 'correct', IS_WRONG: 'wrong' },
        },
    };
    try {
        return require(DATA_SOURCE_PATH);
    } finally {
        if (previousCacheSource === undefined) delete process.env.WORDBOT_CACHE_SOURCE;
        else process.env.WORDBOT_CACHE_SOURCE = previousCacheSource;
        if (previous === undefined) delete process.env.DATA_SOURCE;
        else process.env.DATA_SOURCE = previous;
        if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previousNodeEnv;
    }
}

function formalCacheRows(count = 10) {
    return Array.from({ length: count }, (_, index) => [1, 2].map(variantSlot => ({
        id: `cache-${index + 1}-${variantSlot}`,
        feishu_record_id: `cache-rec-${index + 1}-${variantSlot}`,
        source_word_record_id: `rec-word-${index + 1}`,
        word: `word${index + 1}`,
        level: '中学',
        round_type: 'primary',
        quality_status: 'ready',
        cache_state: 'active',
        variant_slot: variantSlot,
        question_fingerprint: `fp-${index + 1}-${variantSlot}`,
        question_type: 1,
        question_text: `Variant ${variantSlot} uses word${index + 1} naturally today.`,
        context_zh: '\u8fd9\u662f\u5f53\u524d\u9898\u5e72\u5bf9\u5e94\u7684\u5b8c\u6574\u4e2d\u6587\u53e5\u5b50\u3002',
        options: [`A. word${index + 1}`, `B. pear${variantSlot}`, `C. desk${variantSlot}`, `D. chair${variantSlot}`],
        answer: 'A',
        option_meanings: ['\u91ca\u4e49', '\u6c34\u679c', '\u684c\u5b50', '\u6905\u5b50'],
        correct_meaning: '\u91ca\u4e49',
        used_count: 0,
    }))).flat().map(row=>require('./current-policy-fixture').attestRow(row));
}


function formalWordRows(count = 10) {
    return Array.from({ length: count }, (_, index) => ({
        id: `word-${index + 1}`,
        feishu_record_id: `rec-word-${index + 1}`,
        username: 'qiuqiu',
        word: `word${index + 1}`,
        meaning_en: `meaning ${index + 1}`,
        meaning_zh: `meaning ${index + 1}`,
        context_en: `A clear sentence uses word${index + 1} naturally.`,
        context_zh: `Chinese sentence ${index + 1}.`,
        level: 'middle',
        mastery_status: 'pending',
        entered_at: '2026-01-01T00:00:00.000Z',
    }));
}
test('generateQuiz resumes an active complete type-one session before building a new quiz', async () => {
    const questions = Array.from({ length: 10 }, (_, index) => ({
        type: 1,
        word: 'word' + (index + 1),
        record_id: 'rec-' + (index + 1),
        cacheRecordId: 'cache-' + (index + 1),
        source: 'question_cache',
        options: ['A. answer', 'B. other', 'C. another', 'D. last'],
        answer: 'A',
        context: 'Sentence ' + (index + 1) + '.',
    }));
    const dataSource = loadDataSource({
        supabaseExports: {
            getActiveQuizSession: async () => ({
                test_id: 'real-active',
                questions,
                progress: { currentQuestion: 7, answers: Array(7).fill({ option: 0, confidence: 'sure' }) },
            }),
        },
    });

    const quiz = await dataSource.generateQuiz('qiuqiu', 'middle', 'real');

    assert.equal(quiz.testId, 'real-active');
    assert.equal(quiz.questions.length, 10);
    assert.equal(quiz.source, 'question_cache');
    assert.equal(quiz.partialFormalChallenge, false);
    assert.equal(quiz.readyCount, 10);
    assert.equal(quiz.requiredCount, 10);
    assert.deepEqual(quiz.diagnostics, { fallbackUsed: false, resumed: true, requiredCount: 10, readyCount: 10, finalQuestionCount: 10 });
    assert.equal(quiz.progress.currentQuestion, 7);
});

test('generateQuiz forwards mode for real-test-real session recovery', async () => {
    const sessionForMode = mode => ({
        test_id: `${mode}-active`,
        mode,
        questions: mode === 'real'
            ? Array.from({ length: 10 }, (_, index) => ({
                type: 1, word: `real-${index}`, record_id: `meaning-${index}`,
                cacheRecordId: `cache-${index}`, source: 'question_cache',
            }))
            : [{ type: 1, word: 'test-word' }],
        progress: { currentQuestion: 0, answers: [] },
    });
    const requestedModes = [];
    const dataSource = loadDataSource({
        supabaseExports: {
            getActiveQuizSession: async (_user, mode) => {
                requestedModes.push(mode);
                return sessionForMode(mode);
            },
        },
    });

    const realFirst = await dataSource.generateQuiz('qiuqiu', 'middle', 'real');
    const test = await dataSource.generateQuiz('qiuqiu', 'middle', 'test');
    const realAgain = await dataSource.generateQuiz('qiuqiu', 'middle', 'real');

    assert.deepEqual(requestedModes, ['real', 'test', 'real']);
    assert.equal(realFirst.testId, 'real-active');
    assert.equal(test.testId, 'test-active');
    assert.equal(realAgain.testId, 'real-active');
});

test('formal quiz generation creates the authoritative Supabase challenge before persistence', async () => {
    const calls = [];
    const dataSource = loadDataSource({
        supabaseExports: {
            getActiveFormalQuizChallenge: async () => null,
            getActiveQuizSession: async () => null,
            getWordsForUser: async () => formalWordRows(10),
            getAssessmentsForUser: async () => [],
            getQuestionCache: async () => formalCacheRows(10),
            createFormalQuizChallenge: async input => {
                calls.push(input);
                return { challenge_id: 'challenge-1', test_id: input.testId, question_count: 10 };
            },
            saveQuizSession: async () => ({}),
        },
    });

    const quiz = await dataSource.generateQuiz('qiuqiu', 'middle', 'real');

    assert.equal(quiz.error, undefined);
    assert.equal(quiz.questions.length, 10);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].username, 'qiuqiu');
    assert.equal(calls[0].testId, quiz.testId);
    assert.equal(calls[0].questions.length, 10);
    assert.equal(calls[0].questions.every(question => question.source === 'question_cache'), true);
    assert.equal(calls[0].questions[0].cacheRecordId, 'cache-1-1');
});

test('formal generation blocks when authoritative challenge creation is unavailable', async () => {
    let saved = 0;
    const dataSource = loadDataSource({
        supabaseExports: {
            getActiveFormalQuizChallenge: async () => null,
            getWordsForUser: async () => formalWordRows(10),
            getAssessmentsForUser: async () => [],
            getQuestionCache: async () => formalCacheRows(10),
            saveQuizSession: async () => { saved += 1; return {}; },
        },
    });

    await assert.rejects(
        dataSource.generateQuiz('qiuqiu', 'middle', 'real'),
        /FORMAL_CHALLENGE_NOT_CREATED/
    );
    assert.equal(saved, 0);
});

test('test-mode generation never creates a formal Supabase challenge', async () => {
    let calls = 0;
    const dataSource = loadDataSource({
        supabaseExports: {
            getActiveQuizSession: async () => null,
            getWordsForUser: async () => formalWordRows(10),
            getAssessmentsForUser: async () => [],
            getQuestionCache: async () => formalCacheRows(10),
            createFormalQuizChallenge: async () => { calls += 1; },
            saveQuizSession: async () => ({}),
        },
    });

    const quiz = await dataSource.generateQuiz('qiuqiu', 'middle', 'test');

    assert.equal(quiz.questions.length, 10);
    assert.equal(calls, 0);
});

test('formal challenge creation failure blocks the quiz and legacy session persistence', async () => {
    let saved = 0;
    const dataSource = loadDataSource({
        supabaseExports: {
            getActiveQuizSession: async () => null,
            getWordsForUser: async () => formalWordRows(10),
            getAssessmentsForUser: async () => [],
            getQuestionCache: async () => formalCacheRows(10),
            createFormalQuizChallenge: async () => { throw new Error('FORMAL_CHALLENGE_RPC_FAILED'); },
            saveQuizSession: async () => { saved += 1; return {}; },
        },
    });

    await assert.rejects(
        dataSource.generateQuiz('qiuqiu', 'middle', 'real'),
        /FORMAL_CHALLENGE_RPC_FAILED/
    );
    assert.equal(saved, 0);
});

test('formal challenge retries a concurrent reused stem with fresh display history', async () => {
    const now = Date.now();
    let createCalls = 0;
    let displayReads = 0;
    const createdQuestions = [];
    const dataSource = loadDataSource({
        supabaseExports: {
            getActiveFormalQuizChallenge: async () => null,
            getActiveQuizSession: async () => null,
            getWordsForUser: async () => formalWordRows(10),
            getAssessmentsForUser: async () => [],
            getQuestionCache: async () => formalCacheRows(10),
            getFormalDisplayEventsForUser: async () => {
                displayReads += 1;
                return displayReads === 1 ? [] : [{
                    id: 'concurrent-display', user_id: 'user-1', meaning_id: 'word-1',
                    stem: 'Variant 1 uses word1 naturally today.', displayed_at: now,
                    history_expires_at: now + 30 * 24 * 60 * 60 * 1000,
                    counts_for_cooldown: false,
                }];
            },
            createFormalQuizChallenge: async input => {
                createCalls += 1;
                createdQuestions.push(input.questions);
                if (createCalls === 1) throw new Error('createFormalQuizChallenge: FORMAL_CHALLENGE_STEM_REUSED');
                return { challenge_id: 'challenge-retried', test_id: input.testId, question_count: 10 };
            },
            saveQuizSession: async () => ({}),
        },
    });

    const quiz = await dataSource.generateQuiz('qiuqiu', 'middle', 'real');

    assert.equal(createCalls, 2);
    assert.equal(displayReads, 2);
    assert.notEqual(createdQuestions[0][0].cacheRecordId, createdQuestions[1][0].cacheRecordId);
    assert.equal(quiz.challengeId, 'challenge-retried');
});

test('formal challenge hides a reused-stem database error after bounded retry exhaustion', async () => {
    let createCalls = 0;
    const dataSource = loadDataSource({
        supabaseExports: {
            getActiveFormalQuizChallenge: async () => null,
            getActiveQuizSession: async () => null,
            getWordsForUser: async () => formalWordRows(10),
            getAssessmentsForUser: async () => [],
            getFormalDisplayEventsForUser: async () => [],
            getQuestionCache: async () => formalCacheRows(10),
            createFormalQuizChallenge: async () => {
                createCalls += 1;
                throw new Error('createFormalQuizChallenge: FORMAL_CHALLENGE_STEM_REUSED');
            },
            saveQuizSession: async () => { throw new Error('must not persist'); },
        },
    });

    const quiz = await dataSource.generateQuiz('qiuqiu', 'middle', 'real');

    assert.equal(createCalls, 3);
    assert.equal(quiz.code, 'FORMAL_CHALLENGE_NOT_READY');
    assert.equal(quiz.error.includes('FORMAL_CHALLENGE_STEM_REUSED'), false);
    assert.deepEqual(quiz.questions, []);
});


test('generateQuiz discards a seven-question formal session and refuses its submission', async () => {
    const questions = Array.from({ length: 7 }, (_, index) => ({
        type: 1,
        word: 'word' + (index + 1),
        record_id: 'rec-' + (index + 1),
        cacheRecordId: 'cache-' + (index + 1),
        source: 'question_cache',
        options: ['A. answer', 'B. other', 'C. another', 'D. last'],
        answer: 'A',
        context: 'Sentence ' + (index + 1) + '.',
    }));
    const deletedSessions = [];
    const dataSource = loadDataSource({

        supabaseExports: {
            getActiveQuizSession: async () => ({
                test_id: 'real-partial-active',
                questions,
                progress: { currentQuestion: 4, answers: Array(4).fill({ option: 0, confidence: 'sure' }) },
            }),
            getQuizSession: async () => ({ questions }),
            deleteQuizSession: async (username, testId) => {
                deletedSessions.push([username, testId]);
                return { deleted: 1 };
            },
        },
    });

    const quiz = await dataSource.generateQuiz('qiuqiu', 'middle', 'real');

    assert.notEqual(quiz.testId, 'real-partial-active');
    assert.deepEqual(quiz.questions, []);
    assert.deepEqual(deletedSessions, [['qiuqiu', 'real-partial-active']]);
    assert.equal(await dataSource.getActiveQuizSession('qiuqiu', 'real'), null);
    await assert.rejects(
        dataSource.submitAnswers('qiuqiu', 'real-partial-active', questions.map(() => ({ option: 0, confidence: 'sure' }))),
        /FORMAL_QUIZ_INCOMPLETE/
    );
});

test('generateQuiz resumes an active authoritative formal challenge before legacy sessions', async () => {
    const questions = Array.from({ length: 10 }, (_, index) => ({
        type: 1, word: `word-${index + 1}`, record_id: `meaning-${index + 1}`,
        cacheRecordId: `cache-${index + 1}`, source: 'question_cache',
        context: `Sentence ${index + 1}.`, options: ['A', 'B', 'C', 'D'], answer: 'A',
    }));
    const dataSource = loadDataSource({
        supabaseExports: {
            getActiveFormalQuizChallenge: async () => ({
                challenge_id: 'challenge-1', test_id: 'real-authoritative-1',
                mode: 'real', level: 'middle', questions,
                progress: { currentQuestion: 4, answers: Array(4).fill({ option: 0 }) },
            }),
            getActiveQuizSession: async () => ({ test_id: 'real-legacy-1', questions }),
        },
    });
    const quiz = await dataSource.generateQuiz('qiuqiu', 'middle', 'real');
    assert.equal(quiz.testId, 'real-authoritative-1');
    assert.equal(quiz.challengeId, 'challenge-1');
    assert.equal(quiz.progress.currentQuestion, 4);
    assert.equal(quiz.questions.length, 10);
});

test('formal generation skips legacy sessions when challenge storage has no active challenge', async () => {
    const questions = Array.from({ length: 10 }, (_, index) => ({
        type: 1, word: `legacy-${index + 1}`, record_id: `meaning-${index + 1}`,
        cacheRecordId: `cache-${index + 1}`, source: 'question_cache',
        options: ['A', 'B', 'C', 'D'], answer: 'A', context: `Legacy ${index + 1}.`,
    }));
    let legacySessionReads = 0;
    const dataSource = loadDataSource({
        supabaseExports: {
            getActiveFormalQuizChallenge: async () => null,
            getActiveQuizSession: async () => {
                legacySessionReads += 1;
                return { test_id: 'real-legacy-1', questions };
            },
        },
    });

    const quiz = await dataSource.generateQuiz('qiuqiu', 'middle', 'real');

    assert.equal(quiz.testId, undefined);
    assert.equal(quiz.code, 'QUESTION_POOL_EXHAUSTED');
    assert.deepEqual(quiz.questions, []);
    assert.equal(legacySessionReads, 0, 'migrated formal mode must not inspect legacy quiz_sessions');
});
test('legacy seven-question real session with seven assessments is not treated as complete', async () => {
    const questions = Array.from({ length: 7 }, (_, index) => ({
        type: 1,
        word: `word-${index + 1}`,
        record_id: `word-record-${index + 1}`,

        cacheRecordId: `cache-${index + 1}`,
        source: 'question_cache',
        context: `Context ${index + 1}`,
        options: ['A', 'B', 'C', 'D'],
        answer: 'A',
        correctAnswer: 'A',
    }));
    const assessments = questions.map((question, index) => ({
        id: `assessment-${index + 1}`,
        test_id: 'real-legacy-seven',
        word_snapshot: question.word,
        source_word_record_id: question.record_id,
        submitted_answer: 'A',
        answer_confidence: 'sure',
        correct_answer: 'A',
        is_correct: 'correct',
    }));
    const dataSource = loadDataSource({
        supabaseExports: {
            getQuizSession: async () => ({ questions }),
            getAssessmentsForTest: async () => assessments,
        },
    });

    await assert.rejects(
        dataSource.submitAnswers('qiuqiu', 'real-legacy-seven', questions.map(() => ({ option: 0, confidence: 'sure' }))),
        error => error.message === 'FORMAL_QUIZ_INCOMPLETE'
    );
});

test('formal progress updates authoritative challenge instead of legacy quiz session', async () => {
    const calls = [];
    const dataSource = loadDataSource({
        supabaseExports: {
            updateFormalQuizChallengeProgress: async (...args) => {
                calls.push(args);
                return { challenge_id: 'challenge-1', session_state: args[2] };
            },
            updateQuizSessionProgress: async () => { throw new Error('LEGACY_PROGRESS_MUST_NOT_BE_USED'); },
        },
    });
    const result = await dataSource.updateQuizSessionProgress('qiuqiu', 'real-authoritative-1', {
        currentQuestion: 5, answers: [{ option: 0 }],
    });
    assert.equal(result.challenge_id, 'challenge-1');
    assert.deepEqual(calls, [['qiuqiu', 'real-authoritative-1', { currentQuestion: 5, answers: [{ option: 0 }] }]]);
});

test('formal progress returns null when challenge is no longer active', async () => {
    const dataSource = loadDataSource({
        supabaseExports: {
            updateFormalQuizChallengeProgress: async () => null,
            updateQuizSessionProgress: async () => { throw new Error('LEGACY_PROGRESS_MUST_NOT_BE_USED'); },
        },
    });
    const result = await dataSource.updateQuizSessionProgress('qiuqiu', 'real-inactive-1', {
        currentQuestion: 1, answers: [0], baseRevision: 0,
    });
    assert.equal(result, null);
});

test('formal submission rejects ten-question fallback or cache-id-less sessions', async () => {
    const validQuestion = index => ({
        type: 1,
        word: `word-${index + 1}`,

        record_id: `word-record-${index + 1}`,
        cacheRecordId: `cache-${index + 1}`,
        source: 'question_cache',
        context: `Context ${index + 1}`,
        options: ['A', 'B', 'C', 'D'],
        answer: 'A',
        correctAnswer: 'A',
    });

    for (const questions of [
        Array.from({ length: 10 }, (_, index) => ({ ...validQuestion(index), source: 'live_fallback' })),
        Array.from({ length: 10 }, (_, index) => {
            const { cacheRecordId, ...question } = validQuestion(index);
            return question;
        }),
    ]) {
        const dataSource = loadDataSource({
            supabaseExports: {
                getQuizSession: async () => ({ questions }),
                getAssessmentsForTest: async () => [],
                submitAssessment: async () => {
                    throw new Error('SUBMISSION_REACHED');
                },
            },
        });

        await assert.rejects(
            dataSource.submitAnswers('qiuqiu', 'real-untrusted-cache', questions.map(() => ({ option: 0, confidence: 'sure' }))),
            error => error.message === 'FORMAL_QUIZ_CACHE_ONLY_REQUIRED'
        );
    }
});

test('formal submission rejects duplicate or missing meaning IDs before assessment writes', async () => {
    const question = index => ({
        type: 1,
        word: `word-${index + 1}`,
        record_id: `meaning-${index + 1}`,
        cacheRecordId: `cache-${index + 1}`,
        source: 'question_cache',
        options: ['A', 'B', 'C', 'D'],
        answer: 'A',
        correctAnswer: 'A',
    });
    for (const { testId, questions, expected } of [
        {
            testId: 'real-duplicate-meaning',
            questions: Array.from({ length: 10 }, (_, index) => ({
                ...question(index),
                record_id: index === 9 ? 'meaning-1' : `meaning-${index + 1}`,
            })),
            expected: 'FORMAL_QUIZ_DUPLICATE_MEANING_ID',
        },
        {
            testId: 'legacy-real-missing-meaning',
            questions: Array.from({ length: 10 }, (_, index) => {
                const { record_id, ...rest } = question(index);
                return rest;
            }),
            expected: 'FORMAL_QUIZ_MEANING_ID_REQUIRED',
        },
    ]) {
        let writes = 0;
        const dataSource = loadDataSource({
            supabaseExports: {
                getQuizSession: async () => ({ questions }),
                getAssessmentsForTest: async () => [],
                submitAssessment: async () => {
                    writes += 1;
                    return {};
                },
            },
        });
        await assert.rejects(
            dataSource.submitAnswers('qiuqiu', testId, questions.map(() => ({ option: 0 }))),
            error => error.message === expected
        );
        assert.equal(writes, 0);
    }
});

test('requesting real mode does not delete an active test session', async () => {

    const deletedSessions = [];
    const dataSource = loadDataSource({
        supabaseExports: {
            getActiveQuizSession: async () => ({
                test_id: 'test-active-session',
                questions: [{ type: 1, word: 'test-word' }],
            }),
            deleteQuizSession: async (user, testId) => {
                deletedSessions.push([user, testId]);
                return { deleted: 1 };
            },
        },
    });

    await dataSource.generateQuiz('qiuqiu', 'middle', 'real');

    assert.deepEqual(deletedSessions, []);
});
test('formal session recovery accepts only complete cache sessions and rejects invalid sources or meanings', () => {
    const dataSource = loadDataSource();
    const cachedQuestions = Array.from({ length: 10 }, (_, index) => ({
        type: 1,
        word: 'word-' + index,
        record_id: 'meaning-' + index,
        cacheRecordId: 'cache-' + index,
        source: 'question_cache',
    }));

    assert.equal(dataSource.isResumableQuizSession({
        test_id: 'real-valid',
        questions: cachedQuestions,
    }, 'real'), true);
    assert.equal(dataSource.isResumableQuizSession({
        test_id: 'test-old-live',
        questions: cachedQuestions,
    }, 'real'), false);
    assert.equal(dataSource.isResumableQuizSession({
        test_id: 'real-live',
        questions: cachedQuestions.map(({ cacheRecordId, ...question }) => question),
    }, 'real'), false);
    assert.equal(dataSource.isResumableQuizSession({
        test_id: 'real-partial',
        questions: cachedQuestions.slice(0, 9),
    }, 'real'), false);
    assert.equal(dataSource.isResumableQuizSession({
        test_id: 'real-empty',
        questions: [],
    }, 'real'), false);
    assert.equal(dataSource.isResumableQuizSession({
        test_id: 'real-fallback',
        questions: cachedQuestions.map(question => ({ ...question, source: 'live_fallback' })),
    }, 'real'), false);
    assert.equal(dataSource.isResumableQuizSession({
        test_id: 'real-duplicate',
        questions: cachedQuestions.map(question => ({ ...question, record_id: 'same-meaning' })),
    }, 'real'), false);
    assert.equal(dataSource.isResumableQuizSession({
        test_id: 'real-missing-meaning',
        questions: cachedQuestions.map(({ record_id, ...question }) => question),
    }, 'real'), false);
});
test('defaults DATA_SOURCE to supabase and exposes the unified interface', async () => {

    const dataSource = loadDataSource();

    assert.equal(dataSource.name, 'supabase');
    assert.equal(dataSource.DATA_SOURCE, 'supabase');
    assert.equal((await dataSource.getUserByUsername('qiuqiu')).source, 'supabase');
    assert.equal((await dataSource.getWordsForUser('qiuqiu'))[0].source, 'supabase');
    assert.equal((await dataSource.getAssessmentsForUser('qiuqiu'))[0].source, 'supabase');
    assert.equal((await dataSource.getQuestionCache('qiuqiu'))[0].source, 'supabase');
    assert.equal((await dataSource.submitAssessment({ username: 'qiuqiu' })).source, 'supabase');
    assert.equal((await dataSource.updateWordMastery('qiuqiu', 'apple', 'mastered')).source, 'supabase');
    assert.equal((await dataSource.incrementCacheUsedCount('cache-1')).source, 'supabase');
    assert.equal((await dataSource.addWord({ username: 'qiuqiu', word: 'apple', meaning: 'fruit' })).source, 'supabase');
});

test('DATA_SOURCE=supabase fails closed when the Supabase authentication adapter is incomplete', () => {
    assert.throws(
        () => loadDataSource({
            envValue: 'supabase',
            supabaseExports: { loginUser: undefined },
            feishuExports: { loginUser: async () => ({ source: 'feishu-login' }) },
        }),
        /SUPABASE_ADAPTER_INCOMPLETE.*loginUser/
    );
});

test('parent credential readiness is required and forwarded by the Supabase data source', async () => {
    assert.throws(() => loadDataSource({ supabaseExports: { getParentCredentialStatus: undefined } }),
        /SUPABASE_ADAPTER_INCOMPLETE.*getParentCredentialStatus/);
    assert.deepEqual(await loadDataSource().getParentCredentialStatus('configured-parent'),
        { hasParentCredentials: true });
});

test('mastery feedback survives restart and replays its durable result without consulting current words', async () => {
    const testId = 'real-feedback-restart';
    const rows = formalWordRows().map((word, i) => ({ id: `answer-${i}`, test_id: testId,
        word_id: word.id, source_word_record_id: word.feishu_record_id, word_snapshot: word.word,
        is_correct: 'correct', submitted_answer: 'A', assessed_at: '2026-10-02T00:00:00Z' }));
    const feedback = { newlyMasteredMeanings: [{ meaningId: 'word-1', recordId: 'rec-word-1', word: 'word1', meaningZh: '义项' }], masteredWords: ['word1'] };
    const exports = {
        getFormalQuizChallenge: async () => null,
        getAssessmentsForTest: async () => rows,
        getQuizSubmissionMastery: async () => ({ version: 1, baseline: [], result: feedback }),
        getWordsForUser: async () => { throw new Error('replay must not infer feedback from mutable words'); },
    };
    const first = await loadDataSource({ supabaseExports: exports }).submitAnswers('qiuqiu', testId, Array(10).fill(0));
    const restarted = await loadDataSource({ supabaseExports: exports }).submitAnswers('qiuqiu', testId, Array(10).fill(1));
    assert.deepEqual(first.newlyMasteredMeanings, feedback.newlyMasteredMeanings);
    assert.deepEqual(restarted.newlyMasteredMeanings, first.newlyMasteredMeanings);
    assert.deepEqual(restarted.masteredWords, first.masteredWords);
    assert.equal(restarted.correct, 10);
});

test('restart after answer persistence finalizes feedback from saved baseline and immutable evidence', async () => {
    const testId = 'real-feedback-interrupted';
    const words = formalWordRows();
    const prior = words.map((word, i) => ({ id: `prior-${i}`, test_id: 'real-prior-feedback', word_id: word.id,
        source_word_record_id: word.feishu_record_id, word_snapshot: word.word, is_correct: 'correct',
        submitted_answer: 'A', question_text: `Previous sentence ${i}.`, assessed_at: '2026-10-01T00:00:00Z' }));
    const rows = words.map((word, i) => ({ ...prior[i], id: `current-${i}`, test_id: testId,
        question_text: `Current sentence ${i}.`, assessed_at: '2026-10-02T00:00:00Z' }));
    const snapshot = { version: 1, baseline: words.map((w, i) => ({ meaningId: w.id, recordId: w.feishu_record_id,
        word: w.word, meaningZh: '义项', mastered: i === 0, revision: '2026-10-01T00:00:00Z' })) };
    const updated = [];
    const exports = {
        getFormalQuizChallenge: async () => null,
        getAssessmentsForTest: async () => rows,
        getQuizSubmissionMastery: async () => structuredClone(snapshot),
        getMasteryAssessmentsForWords: async () => [...prior, ...rows],
        updateWordMastery: async (_user, _word, status, options) => {
            assert.equal(options.expectedUpdatedAt, '2026-10-01T00:00:00Z');
            updated.push([status, options.sourceWordRecordId]);
        },
        saveQuizSubmissionMasteryResult: async (_user, _id, feedback) => { snapshot.result ||= feedback; return snapshot.result; },
    };
    const result = await loadDataSource({ supabaseExports: exports }).submitAnswers('qiuqiu', testId, Array(10).fill(0));
    assert.equal(result.newlyMasteredMeanings.length, 9);
    assert.equal(snapshot.result.newlyMasteredMeanings.length, 9);
    assert.equal(updated.length, 9);
    const replay = await loadDataSource({ supabaseExports: exports }).submitAnswers('qiuqiu', testId, Array(10).fill(0));
    assert.deepEqual(replay.newlyMasteredMeanings, result.newlyMasteredMeanings);
    assert.equal(updated.length, 9, 'completed feedback replay performs no mastery writes');
    delete snapshot.result;
    snapshot.baseline.forEach(m => { delete m.revision; });
    updated.length = 0;
    const legacy = await loadDataSource({ supabaseExports: exports }).submitAnswers('qiuqiu', testId, Array(10).fill(0));
    assert.deepEqual(legacy.newlyMasteredMeanings, result.newlyMasteredMeanings);
    assert.equal(updated.length, 0, 'legacy snapshots without a revision do not reapply mastery');
});

test('DATA_SOURCE=supabase does not load or enumerate Feishu exports', async () => {
    const dataSource = loadDataSource({ envValue: 'supabase', rejectFeishuAccess: true });
    assert.equal((await dataSource.loginUser({ username: 'test_user', password: 'secret' })).source, 'supabase-login');
});

test('DATA_SOURCE=supabase never falls back to Feishu for updateWord', async () => {
    const dataSource = loadDataSource({
        envValue: 'supabase',
        feishuExports: { updateWord: async () => ({ source: 'feishu' }) },
    });
    assert.throws(() => dataSource.updateWord('qiuqiu', 'apple', {}), /supabaseData\.updateWord is not a function/);
});


test('WORDBOT_CACHE_SOURCE=feishu is rejected in Supabase mode without loading Feishu', () => {
    assert.throws(
        () => loadDataSource({ cacheSource: 'feishu', rejectFeishuAccess: true }),
        /UNSUPPORTED_CACHE_SOURCE.*feishu/
    );
});

test('WORDBOT_CACHE_SOURCE=compare is rejected in Supabase mode without loading Feishu', () => {
    assert.throws(
        () => loadDataSource({ cacheSource: 'compare', rejectFeishuAccess: true }),
        /UNSUPPORTED_CACHE_SOURCE.*compare/
    );
});
test('supabase data source reads stats from Supabase instead of Feishu fallback', async () => {
    const dataSource = loadDataSource({
        supabaseExports: {
            getStats: async username => ({ source: 'supabase-stats', user: username }),
            getAllStats: async () => [{ source: 'supabase-all-stats' }],
        },
        feishuExports: {
            getStats: async username => ({ source: 'feishu-stats', user: username }),
            getAllStats: async () => [{ source: 'feishu-all-stats' }],
        },
    });

    assert.deepEqual(await dataSource.getStats('qiuqiu'), {
        source: 'supabase-stats',
        user: 'qiuqiu',
    });
    assert.deepEqual(await dataSource.getAllStats(), [{ source: 'supabase-all-stats' }]);
});

test('DATA_SOURCE=supabase routes addWords to supabase adapter instead of Feishu fallback', async () => {
    const dataSource = loadDataSource({
        envValue: 'supabase',
        supabaseExports: {
            addWords: async (...args) => ({ source: 'supabase-addWords', args }),
        },
        feishuExports: {
            addWords: async (...args) => ({ source: 'feishu-addWords', args }),
        },
    });

    const result = await dataSource.addWords('qiuqiu', [{ word: 'apple', meaning: 'fruit' }], {
        skipDuplicateWords: true,
    });

    assert.equal(result.source, 'supabase-addWords');
    assert.deepEqual(result.args, ['qiuqiu', [{ word: 'apple', meaning: 'fruit' }], { skipDuplicateWords: true }]);
});

test('DATA_SOURCE=feishu no longer changes the production/default data-source adapter', () => {
    const dataSource = loadDataSource({ envValue: 'feishu' });

    assert.equal(dataSource.name, 'supabase');
    assert.equal(dataSource.DATA_SOURCE, 'supabase');
});

test('production source policy rejects DATA_SOURCE=feishu before data-source loading', () => {
    const { assertProductionRuntimeEnvironment } = require('../startup-env');
    assert.throws(
        () => assertProductionRuntimeEnvironment({
            NODE_ENV: 'production',
            DATA_SOURCE: 'feishu',
            SUPABASE_URL: 'https://wordbot.invalid',
            SUPABASE_SERVICE_ROLE_KEY: 'test-key',
        }),
        /DATA_SOURCE=feishu is not supported in production/
    );
});

test('supabase quiz generation stores questions for submitAnswers routing', async () => {
    const dataSource = loadDataSource({
        supabaseExports: {
            getUserByUsername: async username => ({ username }),
            getWordsForUser: async () => Array.from({ length: 10 }, (_, index) => ({
                id: `word-${index + 1}`,
                feishu_record_id: `rec-word-${index + 1}`,
                word: `word${index + 1}`,
                meaning_en: `meaning ${index + 1}`,
                level: 'middle',
                entered_at: '2026-01-01T00:00:00.000Z',
            })),
            getAssessmentsForUser: async () => [],
            getQuestionCache: async () => formalCacheRows(10),
            submitAssessment: async input => ({ id: 'assessment-1', ...input }),
            updateWordMastery: async () => [],
            incrementCacheUsedCount: async () => ({}),
        },
    });

    const quiz = await dataSource.generateQuiz('qiuqiu', 'middle', 'real');
    const result = await dataSource.submitAnswers(
        'qiuqiu',
        quiz.testId,
        quiz.questions.map(() => ({ option: 0, confidence: 'sure' }))
    );

    assert.equal(quiz.source, 'question_cache');
    assert.equal(quiz.diagnostics.dataSource, 'supabase');
    assert.equal(result.correct, 10);
    assert.equal(result.total, 10);
    assert.equal(result.results[0].translation, quiz.questions[0].contextCN);
    assert.deepEqual(result.results[0].optionMeanings, quiz.questions[0].optionMeanings);
});

test('DATA_SOURCE=supabase routes word management CRUD to Supabase instead of Feishu fallback', async () => {
    const dataSource = loadDataSource({
        envValue: 'supabase',
        supabaseExports: {
            deleteWord: async (...args) => ({ source: 'supabase-delete', args }),
            updateMultiDefinition: async (...args) => ({ source: 'supabase-multi', args }),
            validateWords: async (...args) => ({ source: 'supabase-validate', args }),
        },
        feishuExports: {
            deleteWord: async () => ({ source: 'feishu-delete' }),
            updateMultiDefinition: async () => ({ source: 'feishu-multi' }),
            validateWords: async () => ({ source: 'feishu-validate' }),
        },
    });

    assert.equal((await dataSource.deleteWord('qiuqiu', 'apple', { recordId: 'rec-1' })).source, 'supabase-delete');
    assert.equal((await dataSource.updateMultiDefinition('qiuqiu', ['apple'])).source, 'supabase-multi');
    assert.equal((await dataSource.validateWords('qiuqiu', ['apple'])).source, 'supabase-validate');
});

test('generateQuiz closes an already-submitted active challenge before creating a fresh formal challenge', async () => {
    const staleQuestions = Array.from({ length: 10 }, (_, index) => ({
        type: 1, word: `stale-${index + 1}`, record_id: `meaning-${index + 1}`,
        cacheRecordId: `cache-${index + 1}`, source: 'question_cache',
        context: `Stale sentence ${index + 1}.`, options: ['A', 'B', 'C', 'D'], answer: 'A', correctAnswer: 'A',
    }));
    const persistedAssessments = staleQuestions.map((question, index) => ({
        id: `assessment-${index + 1}`, test_id: 'real-stale-challenge', word_snapshot: question.word,
        source_word_record_id: question.record_id, submitted_answer: 'A', correct_answer: 'A',
        is_correct: 'correct', assessed_at: new Date().toISOString(),
    }));
    let challengeActive = true;
    const closedChallenges = [];
    const dataSource = loadDataSource({
        supabaseExports: {
            getActiveFormalQuizChallenge: async () => challengeActive ? {
                test_id: 'real-stale-challenge', challenge_id: 'challenge-stale', questions: staleQuestions,
            } : null,
            getAssessmentsForUser: async () => persistedAssessments,
            completeFormalQuizChallenge: async (...args) => {
                closedChallenges.push(args);
                challengeActive = false;
                return { test_id: args[1], status: 'submitted' };
            },
            getActiveQuizSession: async () => null,
            getWordsForUser: async () => formalWordRows(10),
            getQuestionCache: async () => formalCacheRows(10),
            createFormalQuizChallenge: async input => ({ challenge_id: 'challenge-fresh', test_id: input.testId }),
        },
    });

    const quiz = await dataSource.generateQuiz('qiuqiu', 'middle', 'real');

    assert.deepEqual(closedChallenges, [['qiuqiu', 'real-stale-challenge']]);
    assert.notEqual(quiz.testId, 'real-stale-challenge');
    assert.equal(quiz.questions.length, 10);
});

test('active formal session lookup closes an already-submitted challenge instead of returning it to the child', async () => {
    const questions = Array.from({ length: 10 }, (_, index) => ({
        type: 1, word: `word-${index + 1}`, record_id: `meaning-${index + 1}`,
        cacheRecordId: `cache-${index + 1}`, source: 'question_cache',
        context: `Sentence ${index + 1}.`, options: ['A', 'B', 'C', 'D'], answer: 'A', correctAnswer: 'A',
    }));
    const assessments = questions.map((question, index) => ({
        id: `assessment-${index + 1}`, test_id: 'real-stale-session', word_snapshot: question.word,
        source_word_record_id: question.record_id, submitted_answer: 'A', correct_answer: 'A',
        is_correct: 'correct', assessed_at: new Date().toISOString(),
    }));
    const closedChallenges = [];
    const dataSource = loadDataSource({
        supabaseExports: {
            getActiveFormalQuizChallenge: async () => ({ test_id: 'real-stale-session', questions }),
            getAssessmentsForUser: async () => assessments,
            completeFormalQuizChallenge: async (...args) => {
                closedChallenges.push(args);
                return { test_id: args[1], status: 'submitted' };
            },
        },
    });

    assert.equal(await dataSource.getActiveFormalQuizChallenge('qiuqiu'), null);
    assert.deepEqual(closedChallenges, [['qiuqiu', 'real-stale-session']]);
});

test('formal submission replaces a void question from the same meaning cache pair before closing the challenge', async () => {
    const calls = [];
    const dataSource = loadDataSource({
        supabaseExports: {
            getUserByUsername: async username => ({ username }),
            getWordsForUser: async () => formalWordRows(10),
            getAssessmentsForUser: async () => [],
            getQuestionCache: async () => formalCacheRows(10).map(row => ({
                ...row,
                word_record_id: row.source_word_record_id,
                context_cn: row.context_zh,
                ...(row.variant_slot === 2
                    ? { cache_state: 'reserved_next_day', available_from: '2020-01-01T00:00:00.000Z' }
                    : {}),
            })),
            submitAssessments: async inputs => {
                calls.push(['submitAssessments', inputs]);
                return inputs.map(input => ({ id: `assessment-${input.sourceWordRecordId}`, ...input }));
            },
            updateWordMastery: async (...args) => calls.push(['updateWordMastery', args]),
            incrementCacheUsedCount: async cacheId => calls.push(['incrementCacheUsedCount', cacheId]),
            invalidateFormalQuizQuestion: async input => {
                calls.push(['invalidateFormalQuizQuestion', input]);
                return { invalidated: true, replacement_required: true };
            },
            replaceFormalQuizQuestion: async input => {
                calls.push(['replaceFormalQuizQuestion', input]);
                return { replaced: true, cache_question_id: input.cacheQuestionId };
            },
        },
    });

    const quiz = await dataSource.generateQuiz('qiuqiu', 'middle', 'real');
    const bad = quiz.questions[0];
    bad.id = 'challenge-question-1';
    bad.answer = '';
    bad.correctAnswer = '';
    const result = await dataSource.submitAnswers(
        'qiuqiu',
        quiz.testId,
        quiz.questions.map(() => ({ option: 0, confidence: 'sure' }))
    );

    assert.equal(result.replacementRequired, true);
    assert.equal(result.code, 'FORMAL_QUESTION_REPLACED');
    assert.equal(Array.isArray(result.replacementQuestions), true);
    assert.equal(result.replacementQuestions.length, 1);
    assert.equal(result.replacementQuestions[0].cacheRecordId, 'cache-1-2');
    assert.notEqual(result.replacementQuestions[0].cacheRecordId, bad.cacheRecordId);
    assert.equal(calls.some(([name]) => name === 'invalidateFormalQuizQuestion'), true);
    assert.equal(calls.some(([name]) => name === 'replaceFormalQuizQuestion'), true);
    assert.equal(calls.some(([name, cacheId]) => name === 'incrementCacheUsedCount' && cacheId === bad.cacheRecordId), false);
});

test('formal submission does not use a reserved replacement before its availability time', async () => {
    const calls = [];
    const dataSource = loadDataSource({
        supabaseExports: {
            getUserByUsername: async username => ({ username }),
            getWordsForUser: async () => formalWordRows(10),
            getAssessmentsForUser: async () => [],
            getQuestionCache: async () => formalCacheRows(10).map(row => ({
                ...row,
                word_record_id: row.source_word_record_id,
                context_cn: row.context_zh,
                ...(row.variant_slot === 2
                    ? { cache_state: 'reserved_next_day', available_from: '2999-01-01T00:00:00.000Z' }
                    : {}),
            })),
            submitAssessments: async inputs => {
                calls.push(['submitAssessments', inputs]);
                return inputs.map(input => ({ id: `assessment-${input.sourceWordRecordId}`, ...input }));
            },
            updateWordMastery: async (...args) => calls.push(['updateWordMastery', args]),
            incrementCacheUsedCount: async cacheId => calls.push(['incrementCacheUsedCount', cacheId]),
            invalidateFormalQuizQuestion: async input => {
                calls.push(['invalidateFormalQuizQuestion', input]);
                return { invalidated: true, replacement_required: true };
            },
            replaceFormalQuizQuestion: async input => calls.push(['replaceFormalQuizQuestion', input]),
        },
    });

    const quiz = await dataSource.generateQuiz('qiuqiu', 'middle', 'real');
    quiz.questions[0].id = 'challenge-question-1';
    quiz.questions[0].answer = '';
    quiz.questions[0].correctAnswer = '';
    const result = await dataSource.submitAnswers(
        'qiuqiu',
        quiz.testId,
        quiz.questions.map(() => ({ option: 0, confidence: 'sure' }))
    );

    assert.equal(result.code, 'FORMAL_REPLACEMENT_NOT_READY');
    assert.equal(result.replacementQuestions.length, 0);
    assert.equal(calls.some(([name]) => name === 'replaceFormalQuizQuestion'), false);
});

test('supabase quiz generation falls back to memory when quiz_sessions table is missing', async () => {
    const missingTableError = new Error("Could not find the table 'public.quiz_sessions' in the schema cache");
    missingTableError.code = 'PGRST205';
    const dataSource = loadDataSource({
        supabaseExports: {
            getUserByUsername: async username => ({ username }),
            getWordsForUser: async () => Array.from({ length: 10 }, (_, index) => ({
                id: `word-${index + 1}`,
                feishu_record_id: `rec-word-${index + 1}`,
                word: `word${index + 1}`,
                meaning_en: `meaning ${index + 1}`,
                level: 'middle',
                entered_at: '2026-01-01T00:00:00.000Z',
            })),
            getAssessmentsForUser: async () => [],
            getQuestionCache: async () => formalCacheRows(10),
            saveQuizSession: async () => {
                throw missingTableError;
            },
            submitAssessment: async input => ({ id: 'assessment-1', ...input }),
            updateWordMastery: async () => [],
            incrementCacheUsedCount: async () => ({}),
        },
    });

    const quiz = await dataSource.generateQuiz('qiuqiu', 'middle', 'real');
    const result = await dataSource.submitAnswers(
        'qiuqiu',
        quiz.testId,
        quiz.questions.map(() => ({ option: 0, confidence: 'sure' }))
    );

    assert.equal(quiz.source, 'question_cache');
    assert.equal(quiz.questions.length, 10);
    assert.equal(result.correct, 10);
    assert.equal(result.total, 10);
});

test('supabase submitAnswers restores questions from persisted session when memory is empty', async () => {
    const persistedQuestions = Array.from({ length: 10 }, (_, index) => ({
        type: 1,
        word: `word${index + 1}`,
        record_id: `rec-word-${index + 1}`,
        level: 'middle',
        context: `I learned word${index + 1} today.`,
        options: [`A. word${index + 1}`, 'B. pear', 'C. desk', 'D. chair'],
        answer: 'A',
        correctAnswer: 'A',
        source: 'question_cache',
        cacheRecordId: `cache-${index + 1}`,
    }));
    const calls = [];
    const dataSource = loadDataSource({
        supabaseExports: {
            getQuizSession: async (username, testId) => {
                calls.push(['getQuizSession', username, testId]);
                return { questions: persistedQuestions };
            },
            deleteQuizSession: async (username, testId) => {
                calls.push(['deleteQuizSession', username, testId]);
                return { deleted: 1 };
            },
            submitAssessment: async input => ({ id: 'assessment-1', ...input }),
            updateWordMastery: async () => [],
            incrementCacheUsedCount: async () => ({}),
        },
    });

    const result = await dataSource.submitAnswers(
        'Qiu Qiu',
        'quiz-after-restart',
        persistedQuestions.map(() => ({ option: 0, confidence: 'sure' }))
    );

    assert.equal(result.correct, 10);
    assert.equal(result.total, 10);
    assert.deepEqual(calls, [
        ['getQuizSession', 'Qiu Qiu', 'quiz-after-restart'],
        ['deleteQuizSession', 'Qiu Qiu', 'quiz-after-restart'],
    ]);
});

test('formal submit fails closed when challenge storage is available but the challenge is missing', async () => {
    const legacyReads = [];
    const persistedQuestions = Array.from({ length: 10 }, (_, index) => ({
        type: 1,
        word: `word${index + 1}`,
        record_id: `meaning-${index + 1}`,
        level: 'middle',
        context: `I learned word${index + 1} today.`,
        options: [`A. word${index + 1}`, 'B. pear', 'C. desk', 'D. chair'],
        answer: 'A',
        correctAnswer: 'A',
        source: 'question_cache',
        cacheRecordId: `cache-${index + 1}`,
    }));
    const dataSource = loadDataSource({
        supabaseExports: {
            getFormalQuizChallenge: async () => null,
            getQuizSession: async (...args) => {
                legacyReads.push(args);
                return { questions: persistedQuestions };
            },
        },
    });

    await assert.rejects(
        dataSource.submitAnswers(
            'Qiu Qiu',
            'real-missing-authoritative-challenge',
            persistedQuestions.map(() => ({ option: 0 }))
        ),
        error => error.message === 'FORMAL_CHALLENGE_NOT_FOUND'
    );
    assert.deepEqual(legacyReads, []);
});

test('supabase quiz session survives data-source module reload smoke path', async () => {
    const sessionStore = new Map();
    const quizRows = {
        getUserByUsername: async username => ({ username }),
        getWordsForUser: async () => Array.from({ length: 10 }, (_, index) => ({
            id: `word-${index + 1}`,
            feishu_record_id: `rec-word-${index + 1}`,
            word: `word${index + 1}`,
            meaning_en: `meaning ${index + 1}`,
            level: 'middle',
            entered_at: '2026-01-01T00:00:00.000Z',
        })),
        getAssessmentsForUser: async () => [],
        getQuestionCache: async () => formalCacheRows(10),
        saveQuizSession: async (username, testId, questions) => {
            sessionStore.set(`${username}:${testId}`, { username, testId, questions });
            return { test_id: testId, questions };
        },
        cleanupExpiredQuizSessions: async () => ({ deleted: 0 }),
        submitAssessment: async input => ({ id: 'assessment-1', ...input }),
        updateWordMastery: async () => [],
        incrementCacheUsedCount: async () => ({}),
    };
    const firstProcess = loadDataSource({ supabaseExports: quizRows });

    const quiz = await firstProcess.generateQuiz('qiuqiu', 'middle', 'real');
    const secondProcess = loadDataSource({
        supabaseExports: {
            ...quizRows,
            getQuizSession: async (username, testId) => sessionStore.get(`${username}:${testId}`) || null,
            deleteQuizSession: async (username, testId) => {
                const deleted = sessionStore.delete(`${username}:${testId}`) ? 1 : 0;
                return { deleted };
            },
        },
    });
    const result = await secondProcess.submitAnswers(
        'qiuqiu',
        quiz.testId,
        quiz.questions.map(() => ({ option: 0, confidence: 'sure' }))
    );

    assert.equal(result.correct, 10);
    assert.equal(result.total, 10);
    assert.equal(sessionStore.has(`qiuqiu:${quiz.testId}`), false);
});
test('repeated submit after the first request deletes the session returns the stored result without new assessments', async () => {
    const questions = Array.from({ length: 10 }, (_, index) => ({
        type: 1,
        word: `word${index + 1}`,
        cacheRecordId: `cache-${index + 1}`,
        record_id: `rec-word-${index + 1}`,
        source: 'question_cache',
        context: `Context ${index + 1}`,
        options: ['A', 'B', 'C', 'D'],
        answer: 'A',
        correctAnswer: 'A',
    }));
    let sessionAvailable = true;
    const assessments = [];
    const dataSource = loadDataSource({
        supabaseExports: {
            getQuizSession: async () => sessionAvailable ? { questions } : null,
            getAssessmentsForUser: async () => assessments,
            submitAssessment: async input => {
                const record = {
                    id: `assessment-${assessments.length + 1}`,
                    test_id: input.testId,
                    word_snapshot: input.word,
                    source_word_record_id: input.sourceWordRecordId,
                    submitted_answer: input.yourAnswer,
                    answer_confidence: input.confidence,
                    correct_answer: input.correctAnswer,
                    is_correct: input.correctness,
                    assessed_at: new Date().toISOString(),
                };
                assessments.push(record);
                return record;
            },
            deleteQuizSession: async () => {
                sessionAvailable = false;
                return { deleted: 1 };
            },
            updateWordMastery: async () => [],
            incrementCacheUsedCount: async () => ({}),
        },
    });
    const answers = questions.map(() => ({ option: 0, confidence: 'sure' }));

    const firstResult = await dataSource.submitAnswers('qiuqiu', 'real-repeat-submit', answers);
    const secondResult = await dataSource.submitAnswers('qiuqiu', 'real-repeat-submit', answers);

    assert.equal(firstResult.alreadySubmitted, false);
    assert.equal(secondResult.alreadySubmitted, true);
    assert.equal(secondResult.total, 10);
    assert.equal(secondResult.correct, 10);
    assert.equal(assessments.length, 10);
});

test('formal submission closes the authoritative challenge, including an idempotent re-submit', async () => {
    const questions = Array.from({ length: 10 }, (_, index) => ({
        type: 1,
        word: `word${index + 1}`,
        cacheRecordId: `cache-${index + 1}`,
        record_id: `rec-word-${index + 1}`,
        source: 'question_cache',
        context: `Context ${index + 1}`,
        options: ['A', 'B', 'C', 'D'],
        answer: 'A',
        correctAnswer: 'A',
    }));
    const assessments = [];
    const closedChallenges = [];
    const dataSource = loadDataSource({
        supabaseExports: {
            getFormalQuizChallenge: async () => ({ questions }),
            getAssessmentsForUser: async () => assessments,
            submitAssessment: async input => {
                const record = {
                    id: `assessment-${assessments.length + 1}`,
                    test_id: input.testId,
                    word_snapshot: input.word,
                    source_word_record_id: input.sourceWordRecordId,
                    submitted_answer: input.yourAnswer,
                    answer_confidence: input.confidence,
                    correct_answer: input.correctAnswer,
                    is_correct: input.correctness,
                    assessed_at: new Date().toISOString(),
                };
                assessments.push(record);
                return record;
            },
            completeFormalQuizChallenge: async (...args) => {
                closedChallenges.push(args);
                return { test_id: args[1], status: 'submitted' };
            },
            updateWordMastery: async () => [],
            incrementCacheUsedCount: async () => ({}),
        },
    });
    const answers = questions.map(() => ({ option: 0, confidence: 'sure' }));

    await dataSource.submitAnswers('qiuqiu', 'real-close-challenge', answers);
    await dataSource.submitAnswers('qiuqiu', 'real-close-challenge', answers);

    assert.deepEqual(closedChallenges, [
        ['qiuqiu', 'real-close-challenge'],
        ['qiuqiu', 'real-close-challenge'],
    ]);
    assert.equal(assessments.length, 10);
});

test('partial persisted assessment resumes the same session without inserting the completed question twice', async () => {
    const questions = [
        { type: 1, word: 'word1', record_id: 'rec-word-1', context: 'Context 1', options: ['A', 'B', 'C', 'D'], answer: 'A', correctAnswer: 'A' },
        { type: 1, word: 'word2', record_id: 'rec-word-2', context: 'Context 2', options: ['A', 'B', 'C', 'D'], answer: 'A', correctAnswer: 'A' },
    ];
    const assessments = [{
        id: 'assessment-1',
        test_id: 'test-partial-submit',
        word_snapshot: 'word1',
        source_word_record_id: 'rec-word-1',
        submitted_answer: 'A',
        answer_confidence: 'sure',
        correct_answer: 'A',
        is_correct: 'correct',
    }];
    let sessionAvailable = true;
    const inserted = [];
    const dataSource = loadDataSource({
        supabaseExports: {
            getQuizSession: async () => sessionAvailable ? { questions } : null,
            getAssessmentsForTest: async () => assessments,
            submitAssessment: async input => {
                const record = { ...assessments[0], id: 'assessment-2', word_snapshot: input.word, source_word_record_id: input.sourceWordRecordId, submitted_answer: input.yourAnswer, correct_answer: input.correctAnswer, is_correct: input.correctness };
                assessments.push(record);
                inserted.push(record);
                return record;
            },
            deleteQuizSession: async () => {
                sessionAvailable = false;
                return { deleted: 1 };
            },
            updateWordMastery: async () => [],
            incrementCacheUsedCount: async () => ({}),
        },
    });

    const result = await dataSource.submitAnswers(
        'qiuqiu',
        'test-partial-submit',
        [{ option: 0, confidence: 'sure' }, { option: 0, confidence: 'sure' }]
    );

    assert.equal(result.total, 2);
    assert.equal(result.correct, 2);
    assert.equal(inserted.length, 1);
    assert.equal(assessments.length, 2);
    assert.equal(sessionAvailable, false);
});

test('missing session with partial persisted assessment returns an explicit incomplete error', async () => {
    const dataSource = loadDataSource({
        supabaseExports: {
            getQuizSession: async () => null,
            getAssessmentsForTest: async () => [{
                id: 'assessment-1',
                test_id: 'real-missing-partial',
                source_word_record_id: 'rec-word-1',
                word_snapshot: 'word1',
                submitted_answer: 'A',
                answer_confidence: 'sure',
                correct_answer: 'A',
                is_correct: 'correct',
            }],
        },
    });

    await assert.rejects(
        dataSource.submitAnswers('qiuqiu', 'real-missing-partial', []),
        error => error.message === 'QUIZ_SUBMISSION_INCOMPLETE'
    );
});

test('missing session with a full set of ungraded assessments stays incomplete', async () => {
    const assessments = Array.from({ length: 10 }, (_, index) => ({
        id: `assessment-${index + 1}`,
        test_id: 'real-ungraded-history',
        source_word_record_id: `rec-word-${index + 1}`,
        word_snapshot: `word${index + 1}`,
        submitted_answer: null,
        correct_answer: 'A',
        is_correct: null,
    }));
    const dataSource = loadDataSource({
        supabaseExports: {
            getQuizSession: async () => null,
            getAssessmentsForTest: async () => assessments,
        },
    });

    await assert.rejects(
        dataSource.submitAnswers('qiuqiu', 'real-ungraded-history', []),
        error => error.message === 'QUIZ_SUBMISSION_INCOMPLETE'
    );
});

test('missing session with one answerless row among ten assessments stays incomplete', async () => {
    const assessments = Array.from({ length: 10 }, (_, index) => ({
        id: `assessment-${index + 1}`,
        test_id: 'real-partly-graded-history',
        source_word_record_id: `rec-word-${index + 1}`,
        word_snapshot: `word${index + 1}`,
        submitted_answer: index === 9 ? '|sure' : 'A|sure',
        correct_answer: 'A',
        is_correct: 'correct',
    }));
    const dataSource = loadDataSource({
        supabaseExports: {
            getQuizSession: async () => null,
            getAssessmentsForTest: async () => assessments,
        },
    });

    await assert.rejects(
        dataSource.submitAnswers('qiuqiu', 'real-partly-graded-history', []),
        error => error.message === 'QUIZ_SUBMISSION_INCOMPLETE'
    );
});

test('missing session with one incomplete row among ten assessments stays incomplete', async () => {
    const assessments = Array.from({ length: 10 }, (_, index) => ({
        id: `assessment-${index + 1}`,
        test_id: 'real-partly-graded-history',
        source_word_record_id: `rec-word-${index + 1}`,
        word_snapshot: `word${index + 1}`,
        submitted_answer: index === 9 ? null : 'A|sure',
        correct_answer: 'A',
        is_correct: index === 9 ? null : 'correct',
    }));
    const dataSource = loadDataSource({
        supabaseExports: {
            getQuizSession: async () => null,
            getAssessmentsForTest: async () => assessments,
        },
    });

    await assert.rejects(
        dataSource.submitAnswers('qiuqiu', 'real-partly-graded-history', []),
        error => error.message === 'QUIZ_SUBMISSION_INCOMPLETE'
    );
});

test('idempotent replay preserves stored scores for malformed legacy options', async () => {
    const assessments = Array.from({ length: 10 }, (_, index) => ({
        id: `assessment-${index + 1}`,
        test_id: 'real-malformed-options',
        source_word_record_id: `rec-word-${index + 1}`,
        word_snapshot: `word${index + 1}`,
        submitted_answer: 'A|sure',
        correct_answer: 'B',
        is_correct: index < 7 ? 'correct' : 'wrong',
        migration_flags: ['malformed_options'],
        options: [],
    }));
    const dataSource = loadDataSource({
        supabaseExports: {
            getQuizSession: async () => null,
            getAssessmentsForTest: async () => assessments,
        },
    });

    const result = await dataSource.submitAnswers('qiuqiu', 'real-malformed-options', []);

    assert.equal(result.alreadySubmitted, true);
    assert.equal(result.correct, 7);
    assert.equal(result.total, 10);
    assert.deepEqual(result.results.map(row => row.correct), [
        true, true, true, true, true, true, true, false, false, false,
    ]);
});

test('missing session with no persisted assessments still returns QUIZ_SESSION_NOT_FOUND', async () => {
    const dataSource = loadDataSource({
        supabaseExports: {
            getQuizSession: async () => null,
            getAssessmentsForUser: async () => [],
        },
    });

    await assert.rejects(
        dataSource.submitAnswers('qiuqiu', 'real-missing-session', []),
        error => error.message === 'QUIZ_SESSION_NOT_FOUND'
    );
});

test('supabase submit idempotency reads only assessments for the submitted test id', async () => {
    const questions = Array.from({ length: 10 }, (_, index) => ({
        type: 1,
        word: `word${index + 1}`,
        cacheRecordId: `cache-${index + 1}`,
        record_id: `rec-word-${index + 1}`,
        source: 'question_cache',
        context: `Context ${index + 1}`,
        options: ['A', 'B', 'C', 'D'],
        answer: 'A',
        correctAnswer: 'A',
    }));
    const calls = [];
    const dataSource = loadDataSource({
        supabaseExports: {
            getQuizSession: async () => ({ questions }),
            getAssessmentsForTest: async (username, testId) => {
                calls.push(['getAssessmentsForTest', username, testId]);
                return [];
            },
            getMasteryAssessmentsForWords: async (username, sourceWordRecordIds) => {
                calls.push(['getMasteryAssessmentsForWords', username, sourceWordRecordIds]);
                return [];
            },
            getAssessmentsForUser: async () => {
                throw new Error('full user assessment scan should not run during submit');
            },
            submitAssessment: async input => ({
                id: `assessment-${input.sourceWordRecordId}`,
                test_id: input.testId,
                word_snapshot: input.word,
                source_word_record_id: input.sourceWordRecordId,
                submitted_answer: input.yourAnswer,
                answer_confidence: input.confidence,
                correct_answer: input.correctAnswer,
                is_correct: input.correctness,
                assessed_at: new Date().toISOString(),
            }),
            deleteQuizSession: async () => ({ deleted: 1 }),
            updateWordMastery: async () => [],
            incrementCacheUsedCount: async () => ({}),
        },
    });

    const result = await dataSource.submitAnswers(
        'qiuqiu',
        'real-fast-submit',
        questions.map(() => ({ option: 0, confidence: 'sure' }))
    );

    assert.equal(result.total, 10);
    assert.ok(calls.some(call => call[0] === 'getAssessmentsForTest'));
});

test('supabase mode uses supabase review functions instead of Feishu fallback', async () => {
    const dataSource = loadDataSource({
        envValue: 'supabase',
        supabaseExports: {
            createReviewRound: async input => ({ source: 'supabase-review', input }),
            prebuildWrongQuestionCache: async input => ({ source: 'supabase-wrong-cache', input }),
        },
        feishuExports: {
            createReviewRound: async input => ({ source: 'feishu-review', input }),
            prebuildWrongQuestionCache: async input => ({ source: 'feishu-wrong-cache', input }),
        },
    });

    assert.equal((await dataSource.createReviewRound({ userId: 'qiuqiu', sourceTestId: 'real-1' })).source, 'supabase-review');
    assert.equal((await dataSource.prebuildWrongQuestionCache({ userId: 'qiuqiu', testId: 'real-1', result: {} })).source, 'supabase-wrong-cache');
});
test('formal recovery does not resume legacy real sessions when challenge storage is unavailable', async () => {
    const questions = Array.from({ length: 10 }, (_, index) => ({
        type: 1, word: `legacy-missing-table-${index + 1}`, record_id: `meaning-${index + 1}`,
        cacheRecordId: `cache-${index + 1}`, source: 'question_cache',
        options: ['A', 'B', 'C', 'D'], answer: 'A', context: `Legacy ${index + 1}.`,
    }));
    const missingChallengeTable = new Error("Could not find the table 'public.quiz_challenges' in the schema cache");
    let legacySessionReads = 0;
    const dataSource = loadDataSource({
        supabaseExports: {
            getActiveFormalQuizChallenge: async () => { throw missingChallengeTable; },
            getActiveQuizSession: async () => {
                legacySessionReads += 1;
                return { test_id: 'real-legacy-missing-table', questions };
            },
        },
    });

    const quiz = await dataSource.generateQuiz('qiuqiu', 'middle', 'real');

    assert.equal(quiz.testId, undefined);
    assert.equal(quiz.code, 'FORMAL_CHALLENGE_NOT_READY');
    assert.deepEqual(quiz.questions, []);
    assert.equal(quiz.diagnostics.fallbackUsed, false);
    assert.equal(legacySessionReads, 0, 'formal challenge storage failure must not fall through to legacy quiz_sessions');
});
test('submission replay also completes server-side game reward credit before returning success',async()=>{
    const testId='real-reward-replay';
    const rows=Array.from({length:10},(_,i)=>({id:`answer-${i}`,test_id:testId,source_word_record_id:`meaning-${i}`,word_snapshot:'apple',is_correct:'correct',submitted_answer:'A',question_text:`Context ${i}`,question_type:'1'}));
    const credits=[];
    const dataSource=loadDataSource({supabaseExports:{getAssessmentsForTest:async()=>rows,creditGameReward:async(user,id,reward)=>{credits.push({user,id,minutes:reward.minutes});return {minutes:10,revision:'saved'};}}});
    const result=await dataSource.submitAnswers('qiuqiu',testId,[]);
    assert.equal(result.gameState.minutes,10);
    assert.deepEqual(credits,[{user:'qiuqiu',id:testId,minutes:10}]);
});

test('self-selected short practice resumes its own stored progress without making another quiz', async () => {
    const questions = Array.from({length:3},(_,i)=>({type:1,record_id:`short-${i}`,cacheRecordId:`cache-${i}`,source:'question_cache',challengeSize:3}));
    const dataSource = loadDataSource({supabaseExports:{
        getUserLearningSettings: async()=>({learningLevel:'中学'}),
        getActiveFormalQuizChallenge: async(user, options)=>{assert.equal(options.mode,'practice');return {test_id:'practice-short',mode:'practice',questions,progress:{currentQuestion:1,answers:[0],revision:2}};},
        getAssessmentsForUser: async()=>[],
    }});
    const quiz = await dataSource.generateQuiz('qiuqiu','小学','real',{mode:'custom',meaningIds:[]});
    assert.equal(quiz.requiredCount,3);
    assert.equal(quiz.progress.revision,2);
    assert.equal(quiz.level,'中学');
    assert.equal(quiz.diagnostics.resumed,true);
    assert.equal(quiz.mode,'practice');
});

test('a complete three-question formal challenge submits after restart and earns no game time', async () => {
    let stored;
    const saved = [];
    let masteryWrites = 0;
    const exports = {
        getUserLearningSettings: async()=>({learningLevel:'中学'}),
        getUserByUsername: async username=>({username}),
        getWordsForUser: async()=>formalWordRows(3),
        getAssessmentsForUser: async()=>[],
        getQuestionCache: async()=>formalCacheRows(3),
        getActiveFormalQuizChallenge: async()=>null,
        getFormalQuizChallenge: async()=>stored,
        createFormalQuizChallenge: async input=>{stored={test_id:input.testId,questions:input.questions};return {challenge_id:'short-created'};},
        submitAssessment: async input=>{saved.push(input);return {id:`a-${saved.length}`,...input};},
        updateWordMastery: async()=>{masteryWrites++;return [];},
        incrementCacheUsedCount: async()=>({}),
    };
    const quiz = await loadDataSource({supabaseExports:exports}).generateQuiz('qiuqiu','middle','real',{mode:'random',meaningIds:[]});
    assert.equal(stored.questions.length,3);
    const result = await loadDataSource({supabaseExports:exports}).submitAnswers('qiuqiu',quiz.testId,Array(3).fill({option:0,confidence:'sure'}));
    assert.equal(result.total,3);
    assert.equal(result.correct,3);
    assert.equal(result.gameReward.minutes,0);
    assert.equal(saved.length,3);
    assert.equal(masteryWrites,3);
});

test('self-selected practice persists its server identity and resumes submission after restart without mastery or rewards', async () => {
    let stored; const writes=[];
    const exports={
      getUserLearningSettings:async()=>({learningLevel:'中学'}),getUserByUsername:async username=>({username}),
      getWordsForUser:async()=>formalWordRows(3),getAssessmentsForUser:async()=>[],getQuestionCache:async()=>formalCacheRows(3),
      getActiveFormalQuizChallenge:async()=>null,getFormalQuizChallenge:async()=>stored,
      createFormalQuizChallenge:async input=>{stored={test_id:input.testId,mode:'practice',questions:input.questions};return {challenge_id:'practice-stored'};},
      submitAssessment:async input=>{writes.push(input);return {id:`a-${writes.length}`,...input};},
      updateWordMastery:async()=>assert.fail('practice mastery write'),
      creditGameReward:async()=>assert.fail('practice reward'),
      completeFormalQuizChallenge:async()=>({status:'submitted'}),incrementCacheUsedCount:async()=>({}),
    };
    const quiz=await loadDataSource({supabaseExports:exports}).generateQuiz('qiuqiu','middle','real',{mode:'custom',meaningIds:['word-1']});
    assert.match(stored.test_id,/^practice-/);
    const result=await loadDataSource({supabaseExports:exports}).submitAnswers('qiuqiu',quiz.testId,Array(3).fill(0));
    assert.equal(result.mode,'practice');assert.equal(result.total,3);assert.equal(result.gameReward.eligible,false);
    assert.equal(writes.length,3);
});
