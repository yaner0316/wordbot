const {startMiniMaxCall}=require('./minimax-call-log');
const {QUESTION_POLICY,hasCurrentStemReview,optionFingerprint}=require('./question-policy');
const { formatOptionSurface, targetSurface, hasCurrentSurfaceEvidence } = require('./question-surface');
const { CONTENT_REVIEW_POLICY, hasCurrentContentReview } = require('./question-content-review');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

require('dotenv').config({ path: path.join(__dirname, '.env') });

const supabase = require('./supabase-client');
const { isRealAssessment, getAssessmentMode, normalizeAssessmentMode } = require('./assessment-mode');
const { assertFormalQuizQuestions } = require('./formal-quiz-session');
const { evaluateMeaningAnswer } = require('./meaning-review');
const { evaluateMeaningMastery } = require('./mastery-evidence');
const { resolveSavedMastery } = require('./mastery-service');
const { summarizeReviewRound } = require('./review-session');
const {
    getCacheQuestionReadinessIssues,
    summarizeCacheStatus,
} = require('./question-cache');
const { getReadyPrimaryPairIssues } = require('./question-cache-pair');
const {
    generateElementaryDistractors,
    generateElementaryTemplateContext,
} = require('./elementary-context');
const { hasMeaningfulChineseMeaning } = require('./question-quality');
const { normalizeChineseMeaning } = require('./chinese-meaning');
const { isContextSentenceTranslationAcceptable } = require('./context-sentence-translation');
const { generateSupabaseDistractors } = require('./supabase-distractors');
const { isDistractorSurface } = require('./generate-distractors');
const { buildMiniMaxRequestBody, getMiniMaxSettings, assertMiniMaxHttpStatus, isMiniMaxProviderError, assertMiniMaxResponse, miniMaxFallback } = require('./minimax-settings');
const { normalizeArticleContext } = require('./article-context');
const { findStemLeakages, hasStemAnswerOrCognateLeak } = require('./stem-leakage');
const { auditUniqueAnswer, buildAttestedQuestionSourceVersion } = require('./question-semantic-audit');
const { TEACHING_ANALYSIS_POLICY, getTeachingAnalysisIssues } = require('./teaching-analysis');
const { buildInitialVariantMetadata } = require('./cache-lifecycle');
const { createSupabaseAdminAdapter } = require('./supabase-admin');
const { createSupabaseAuthAdapter } = require('./supabase-auth');
const { createSupabaseMaintenanceAdapter } = require('./supabase-maintenance');
const { fingerprintQuestion } = require('./question-generation-service');
const { invalidateVariantFromStage, checkpointInvalidationStageForIssues, retireTranslationCheckpoint } = require('./question-generation-checkpoint');
const { levelPolicy, isSupportedLevel, levelGuidance, hasCurrentLevelFit } = require('./high-school-fit');
const { summarizeQuestionGenerationJobs } = require('./question-generation-job');
const { summarizeUserQuestionReadiness } = require('./question-generation-observability');
const { normalizeGenerationWord, isValidGenerationWord, invalidGenerationWordError, classifyGenerationJobs } = require('./question-generation-eligibility');
const { WORD_QUIZ_COOLDOWN_MS } = require('./quiz-cooldown');
const { countEligibleReadyMeaningsByLevel, summarizeQuizLearningAvailability } = require('./quiz-word-queue');
const {
    toFeishuWordRecord,
    toFeishuAssessmentRecord,
    toFeishuCacheRow,
    normalizeFormalDisplayEvent,
} = require('./quiz-adapter');
const { translateSupabaseContext, translateSupabaseWords } = require('./supabase-translations');
const { SELECTED_SENSE_FLOW_FLAG, hasSelectedSenseFlowFlag, buildMeaningChoiceOptions } = require('./selected-sense-flow');
const {
    DEFAULT_LEARNING_LEVEL,
    ELEMENTARY_LEVEL, isPrimaryLevel,
    HIGH_LEVEL,
    JUNIOR_HIGH_LEVEL,
    LEVELS,
    normalizeLevel,
} = require('./learning-level');

const PAGE_SIZE = 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VALID_CORRECTNESS = new Set(['correct', 'wrong']);
const VALID_CONFIDENCE = new Set(['sure', 'guess']);
const { getQuizSubmissionMasteryWithClient, ensureQuizSubmissionMasteryWithClient,
    saveQuizSubmissionMasteryResultWithClient } = require('./submission-mastery-feedback');
const VALID_MASTERY_STATUS = new Set(['pending', 'recognized', 'consolidating', 'mastered']);
const VALID_LEARNING_LEVELS = new Set(LEVELS);
const { LEVEL_CHANGE_COOLDOWN_MS } = require('./user-learning-settings');
const QUIZ_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

function canonicalUsernameKey(value) {
    return String(value || '').trim().replace(/\s+/g, '').toLowerCase();
}

function requireUsername(username) {
    const key = canonicalUsernameKey(username);
    if (!key) throw new Error('USERNAME_REQUIRED');
    return key;
}

function ensureNoError(error, label) {
    if (error) {
        throw new Error(`${label}: ${error.message}`);
    }
}

function isUuid(value) {
    return UUID_RE.test(String(value || '').trim());
}

function toIsoString(value = Date.now()) {
    if (value instanceof Date) return value.toISOString();
    if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString();
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return new Date(numeric).toISOString();
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
    return new Date().toISOString();
}

function toMillis(value = Date.now()) {
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return numeric;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : Date.now();
}

function learningDay(value) {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date(toIsoString(value)));
}

function normalizeQuestionType(value) {
    const text = String(value || '').trim();
    if (!['1', '2', '3', '4'].includes(text)) throw new Error('QUESTION_TYPE_REQUIRED');
    return text;
}

function normalizeCorrectness(value) {
    const text = String(value || '').trim().toLowerCase();
    if (!VALID_CORRECTNESS.has(text)) throw new Error('CORRECTNESS_REQUIRED');
    return text;
}

function normalizeConfidence(value) {
    const text = String(value || 'sure').trim().toLowerCase();
    if (!VALID_CONFIDENCE.has(text)) throw new Error('ANSWER_CONFIDENCE_REQUIRED');
    return text;
}

function normalizeMasteryStatus(value) {
    const text = String(value || '').trim().toLowerCase();
    if (!VALID_MASTERY_STATUS.has(text)) throw new Error('MASTERY_STATUS_REQUIRED');
    return text;
}

function normalizeLearningLevel(value) {
    const normalized = normalizeLevel(value);
    if (!VALID_LEARNING_LEVELS.has(normalized)) throw new Error(`invalid learning level: ${value}`);
    return normalized;
}

function normalizeOptionalLearningLevel(value) {
    return normalizeLevel(value, { allowNull: true });
}

function buildLearningSettingsFromUser(user, { now = Date.now() } = {}) {
    const learningLevel = normalizeLearningLevel(user?.learning_level || DEFAULT_LEARNING_LEVEL);
    const levelChangedAt = user?.level_changed_at ? toMillis(user.level_changed_at) : 0;
    const nextLevelChangeAt = levelChangedAt ? levelChangedAt + LEVEL_CHANGE_COOLDOWN_MS : now;
    return {
        userId: user?.username || '',
        learningLevel,
        levelChangedAt: levelChangedAt || null,
        nextLevelChangeAt,
        canChangeLevel: !levelChangedAt || now >= nextLevelChangeAt,
        questionCacheStatus: 'not_started',
    };
}

function normalizePartsOfSpeech(value) {
    const raw = Array.isArray(value) ? value.join(',') : String(value || '');
    if (!raw.trim()) return [];
    const abbreviations = new Map([
        ['n.', 'noun'], ['n', 'noun'],
        ['v.', 'verb'], ['v', 'verb'],
        ['adj.', 'adjective'], ['adj', 'adjective'],
        ['adv.', 'adverb'], ['adv', 'adverb'],
    ]);
    return raw
        .split(',')
        .map(part => part.trim().toLowerCase())
        .filter(Boolean)
        .map(part => abbreviations.get(part) || part);
}

function normalizeQualityFlags(value) {
    if (Array.isArray(value)) return value;
    const raw = String(value || '').trim();
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.map(item => String(item || '').trim()).filter(Boolean);
    } catch {}
    return raw.split(',').map(item => item.trim()).filter(Boolean);
}

function escapeRegExp(value) {
    return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasWholeWord(context, word) {
    const key = String(word || '').trim();
    if (!key || !/^[a-z]+(?:[ '-][a-z]+)*$/i.test(key)) return false;
    return new RegExp(`\\b${escapeRegExp(key)}\\b`, 'i').test(String(context || ''));
}

function blankWordInContext(context, word) {
    const blanked = String(context || '').replace(new RegExp(`\\b${escapeRegExp(word)}\\b`, 'i'), '_____');
    return normalizeArticleContext(blanked).text;
}

function normalizeQuestionStem(value) {
    return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function shuffled(values) {
    const result = [...values];
    for (let index = result.length - 1; index > 0; index--) {
        const swapIndex = crypto.randomInt(0, index + 1);
        [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
    }
    return result;
}

function uniqueWords(values, correctWord) {
    const correct = String(correctWord || '').trim().toLowerCase();
    const seen = new Set();
    const result = [];
    for (const value of values || []) {
        const word = String(value || '').trim();
        const key = word.toLowerCase();
        if (!word || key === correct || seen.has(key)) continue;
        if (!isDistractorSurface(word)) continue;
        seen.add(key);
        result.push(word);
    }
    return result;
}

function storedWordSpelling(value) {
    const spelling = normalizeGenerationWord(value);
    return spelling.toLowerCase() === 'russian' ? 'Russian' : spelling;
}

function normalizeWordInput(input) {
    if (typeof input === 'string') {
        const [wordPart, ...meaningParts] = input.split('|');
        const meaning = meaningParts.join('|').trim();
        return {
            word: normalizeGenerationWord(wordPart).toLowerCase(),
            meaning: meaning || String(wordPart || '').trim().toLowerCase(),
            meaningZh: meaning || null,
            raw: input,
        };
    }
    const word = normalizeGenerationWord(input?.word || input?.Word).toLowerCase();
    const meaning = String(input?.meaning || input?.Meaning || input?.meaningEn || input?.Meaning_EN || '').trim();
    const meaningZh = String(input?.meaningZh || input?.cnMeaning || input?.CN_Meaning || '').trim();
    return {
        word,
        meaning: meaning || meaningZh || word,
        meaningZh: meaningZh || null,
        context: input?.context || input?.Context || input?.contextEn,
        contextZh: input?.contextZh || input?.Context_CN,
        level: input?.level || input?.Level,
        partsOfSpeech: input?.partsOfSpeech || input?.pos || input?.POS,
        recordTime: input?.recordTime || input?.record_time,
        raw: input,
    };
}

function normalizeWordInputs(words) {
    return (words || []).map(normalizeWordInput).filter(entry => entry.word);
}

async function fetchAllRows(buildQuery, label) {
    const rows = [];
    for (let from = 0; ; from += PAGE_SIZE) {
        const to = from + PAGE_SIZE - 1;
        const { data, error } = await buildQuery().range(from, to);
        ensureNoError(error, label);
        rows.push(...(data || []));
        if (!data || data.length < PAGE_SIZE) break;
    }
    return rows;
}

async function getUserByUsernameWithClient(client, username) {
    const usernameKey = requireUsername(username);
    const { data, error } = await client
        .from('users')
        .select('*')
        .eq('username_key', usernameKey)
        .maybeSingle();
    ensureNoError(error, 'getUserByUsername');
    return data ? { ...data, username_key: data.username_key || usernameKey } : null;
}

async function requireUserByUsername(client, username) {
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) throw new Error(`USER_NOT_FOUND: ${username}`);
    return user;
}

async function getUserByUsername(username) {
    return getUserByUsernameWithClient(supabase, username);
}

async function getPartsOfSpeechByWordId(wordIds) {
    return getPartsOfSpeechByWordIdWithClient(supabase, wordIds);
}

async function getWordsForUser(username, level) {
    return getWordsForUserWithClient(supabase, username, level);
}

async function getWordsForUserWithClient(client, username, level, options = {}) {
    const user = await resolveOptionalPreloadedUser(client, username, options);
    if (!user) return [];
    const effectiveLevel = normalizeOptionalLearningLevel(level);
    const rows = await fetchAllRows(
        () => {
            let query = client
                .from('words')
                .select('*').is('deleted_at', null)
                .eq('user_id', user.id)
                .order('entered_at', { ascending: true })
                .order('id', { ascending: true });
            if (effectiveLevel) query = query.eq('level', effectiveLevel);
            return query;
        },
        'getWordsForUser'
    );
    const posByWordId = await getPartsOfSpeechByWordIdWithClient(client, rows.map((row) => row.id));
    return rows.map((row) => {
        const partsOfSpeech = posByWordId.get(row.id) || [];
        return {
            ...row,
            username: user.username,
            username_key: user.username_key,
            POS: partsOfSpeech.join(', '),
            parts_of_speech: partsOfSpeech,
        };
    });
}

// Formal challenge selection does not need the parts-of-speech join used by
// the parent editor. Keep this path narrow so login/challenge generation does
// not depend on a second table query.
const QUIZ_ASSESSMENT_SELECT_COLUMNS = [
    'id',
    'feishu_record_id',
    'user_id',
    'word_id',
    'source_word_record_id',
    'test_id',
    'assessment_kind',
    'is_real_assessment',
    'assessed_at',
    'created_at',
    'question_type',
    'level',
    'word_snapshot',
    'question_text',
    'correct_answer',
    'submitted_answer',
    'answer_confidence',
    'is_correct',
    'source',
].join(', ');

const QUESTION_CACHE_SELECT_COLUMNS = [
    'id',
    'feishu_record_id',
    'user_id',
    'word_id',
    'source_word_record_id',
    'level',
    'round_type',
    'quality_status',
    'ai_audit_status',
    'source_version',
    'cache_state',
    'variant_slot',
    'question_fingerprint',
    'available_from',
    'question_type',
    'question_text',
    'context_zh',
    'suffix',
    'options',
    'answer',
    'option_meanings',
    'teaching_analysis',
    'correct_meaning',
    'used_count',
    'generated_at',
].join(', ');

async function resolveOptionalPreloadedUser(client, username, options = {}) {
    if (options && Object.prototype.hasOwnProperty.call(options, 'user')) {
        return await options.user;
    }
    return getUserByUsernameWithClient(client, username);
}

async function getQuizWordsForUserWithClient(client, username, level, options = {}) {
    const user = await resolveOptionalPreloadedUser(client, username, options);
    if (!user) return [];
    const effectiveLevel = normalizeOptionalLearningLevel(level);
    const rows = await fetchAllRows(
        () => {
            let query = client
                .from('words')
                .select('*').is('deleted_at', null)
                .eq('user_id', user.id)
                .order('entered_at', { ascending: true })
                .order('id', { ascending: true });
            if (effectiveLevel) query = query.eq('level', effectiveLevel);
            return query;
        },
        'getQuizWordsForUser'
    );
    return rows.map(row => ({
        ...row,
        username: user.username,
        username_key: user.username_key,
        POS: row.POS || row.pos || '',
        parts_of_speech: Array.isArray(row.parts_of_speech) ? row.parts_of_speech : [],
    }));
}

async function getAssessmentsForUser(username) {
    return getAssessmentsForUserWithClient(supabase, username);
}

async function getAssessmentsForUserWithClient(client, username) {
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return [];
    const rows = await fetchAllRows(
        () => client
            .from('assessments')
            .select('*')
            .eq('user_id', user.id)
            .order('assessed_at', { ascending: true })
            .order('id', { ascending: true }),
        'getAssessmentsForUser'
    );
    return decorateAssessmentRows(rows, user);
}

async function getQuizAssessmentsForUserWithClient(client, username, options = {}) {
    const user = await resolveOptionalPreloadedUser(client, username, options);
    if (!user) return [];
    const rows = await fetchAllRows(
        () => client
            .from('assessments')
            .select(QUIZ_ASSESSMENT_SELECT_COLUMNS)
            .eq('user_id', user.id)
            .order('assessed_at', { ascending: true })
            .order('id', { ascending: true }),
        'getQuizAssessmentsForUser'
    );
    return decorateAssessmentRows(rows, user);
}

async function getFormalDisplayEventsForUserWithClient(client, username, options = {}) {
    const user = await resolveOptionalPreloadedUser(client, username, options);
    if (!user) return [];
    const rows = await fetchAllRows(
        () => client
            .from('quiz_display_events')
            .select('id, user_id, meaning_id, stem, displayed_at, history_expires_at, counts_for_cooldown')
            .eq('user_id', user.id)
            .order('displayed_at', { ascending: true })
            .order('id', { ascending: true }),
        'getFormalDisplayEventsForUser'
    );
    return rows.map(row => ({ ...row, username: user.username }));
}

function mapSupabaseWordRecord(row, user, partsOfSpeech = []) {
    const masteryStatus = normalizeMasteryStatus(row?.mastery_status);
    return {
        word: String(row?.word || '').trim(),
        meaning: String(row?.meaning_en || '').trim(),
        cnMeaning: String(row?.meaning_zh || '').trim(),
        context: String(row?.context_en || '').trim(),
        contextCN: String(row?.context_zh || '').trim(),
        distractors: Array.isArray(row?.distractors) ? row.distractors.join(',') : String(row?.distractors || '').trim(),
        status: masteryStatus.charAt(0).toUpperCase() + masteryStatus.slice(1),
        mastery_status: masteryStatus,
        qualityFlags: Array.isArray(row?.quality_flags) ? row.quality_flags.join(',') : String(row?.quality_flags || '').trim(),
        qualityNote: String(row?.quality_note || '').trim(),
        level: row?.level || '',
        entered_at: row?.entered_at || null,
        record_id: row?.feishu_record_id || row?.id || '',
        word_id: row?.id || '',
        user: user?.username || '',
        POS: partsOfSpeech.join(', '),
        parts_of_speech: partsOfSpeech,
    };
}

async function getWordWithClient(client, username, word) {
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return null;
    const target = String(word || '').trim().toLowerCase();
    if (!target) return null;
    const rows = await getWordsForUserWithClient(client, user.username, null);
    const row = rows.find(item => String(item.word || '').trim().toLowerCase() === target);
    return row ? mapSupabaseWordRecord(row, user, row.parts_of_speech || []) : null;
}

async function getWordByRecordIdWithClient(client, recordId, username = '') {
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return null;
    const target = String(recordId || '').trim();
    if (!target) return null;
    const rows = await getWordsForUserWithClient(client, user.username, null);
    const row = rows.find(item => String(item.id || '').trim() === target
        || String(item.feishu_record_id || '').trim() === target);
    return row ? mapSupabaseWordRecord(row, user, row.parts_of_speech || []) : null;
}

async function listUserWordsWithClient(client, username, options = {}) {
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return { words: [], page: 1, pageSize: 20, total: 0, totalPages: 1 };
    const pageSize = Math.max(1, Math.min(50, Number(options.pageSize) || 20));
    const page = Math.max(1, Number(options.page) || 1);
    const requestedStatus = String(options.status || '').trim();
    const status = requestedStatus === 'optF5P0W3O' ? 'mastered' : requestedStatus.toLowerCase();
    const rows = await getWordsForUserWithClient(client, user.username, null, { user });
    const filtered = rows
        .filter(row => {
            const stage = normalizeMasteryStatus(row.mastery_status);
            return !status || stage === status || (status === 'consolidating' && stage === 'recognized');
        })
        .sort((left, right) => String(left.word || '').localeCompare(String(right.word || '')));
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * pageSize;
    return {
        words: filtered.slice(start, start + pageSize).map(row => mapSupabaseWordRecord(row, user, row.parts_of_speech || [])),
        page: safePage,
        pageSize,
        total,
        totalPages,
    };
}

function toHistoryAnswer(row) {
    const submitted = String(row?.submitted_answer || '').trim();
    const [option, confidence = ''] = submitted.split('|');
    return {
        option: option.trim(),
        confidence: String(row?.answer_confidence || confidence || '').trim(),
    };
}

function normalizeHistoryQuestionText(value) {
    return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function historyFeedbackKey(row) {
    const options = Array.isArray(row?.options)
        ? row.options.map(value => normalizeHistoryQuestionText(value)).join('|')
        : '';
    return [
        row?.user_id,
        row?.word_id,
        normalizeHistoryQuestionText(row?.question_text),
        String(row?.answer || row?.correct_answer || '').trim().toUpperCase(),
        options,
    ].join(':');
}

function isSubmittedHistoryAssessment(row) {
    const correctness = String(row?.is_correct || '').trim().toLowerCase();
    return correctness === 'correct' || correctness === 'wrong';
}

function historyRowNeedsFeedback(row) {
    if ((Number(row?.question_type) || 1) === 4) return false;
    const hasOptionMeanings = Boolean(validChineseMeanings(row?.option_meanings));
    const hasContextCN = Boolean(String(row?.context_zh || row?.contextCN || '').trim());
    return !hasOptionMeanings || !hasContextCN;
}

async function getHistoryQuestionFeedbackWithClient(client, rows) {
    const targetRows = (rows || []).filter(historyRowNeedsFeedback);
    if (!targetRows.length) return { byId: new Map(), byKey: new Map() };
    const userIds = [...new Set(targetRows.map(row => String(row?.user_id || '').trim()).filter(Boolean))];
    const wordIds = [...new Set(targetRows.map(row => String(row?.word_id || '').trim()).filter(Boolean))];
    const sourceQuestionIds = [...new Set(targetRows.map(row => String(row?.source_question_id || '').trim()).filter(Boolean))];
    if (!userIds.length || (!wordIds.length && !sourceQuestionIds.length)) {
        return { byId: new Map(), byKey: new Map() };
    }
    const queries = [];
    for (let offset = 0; offset < wordIds.length; offset += 100) {
        const batch = wordIds.slice(offset, offset + 100);
        queries.push(fetchAllRows(
            () => client
                .from('question_cache')
                .select('id, user_id, word_id, source_word_record_id, question_text, options, answer, context_zh, option_meanings')
                .in('user_id', userIds)
                .in('word_id', batch),
            'getQuizHistory.questionFeedback'
        ));
    }
    const missingWordRowIds = targetRows
        .filter(row => !String(row?.word_id || '').trim() && String(row?.source_question_id || '').trim())
        .map(row => String(row.source_question_id).trim());
    for (let offset = 0; offset < missingWordRowIds.length; offset += 100) {
        const batch = missingWordRowIds.slice(offset, offset + 100);
        queries.push(fetchAllRows(
            () => client
                .from('question_cache')
                .select('id, user_id, word_id, source_word_record_id, question_text, options, answer, context_zh, option_meanings')
                .in('id', batch),
            'getQuizHistory.questionFeedback'
        ));
    }
    const cacheRows = (await Promise.all(queries)).flat();
    const byId = new Map();
    const rowsByKey = new Map();
    for (const cacheRow of cacheRows) {
        byId.set(String(cacheRow.id || '').trim(), cacheRow);
        const key = historyFeedbackKey(cacheRow);
        if (!rowsByKey.has(key)) rowsByKey.set(key, []);
        rowsByKey.get(key).push(cacheRow);
    }
    const byKey = new Map([...rowsByKey].filter(([, candidates]) => candidates.length === 1)
        .map(([key, candidates]) => [key, candidates[0]]));
    return { byId, byKey };
}

function validChineseMeanings(values) {
    if (!Array.isArray(values) || values.length !== 4) return null;
    const normalized = values.map(value => String(value || '').trim());
    if (!normalized.every(hasMeaningfulChineseMeaning)) return null;
    // Distinct wrong English options may have the same Chinese gloss.
    return normalized;
}

function hasCompleteChineseContext(context, translation, correctMeaning = '') {
    return isContextSentenceTranslationAcceptable({
        type: 1,
        context: String(context || '').trim(),
        contextCN: String(translation || '').trim(),
        correctMeaning: String(correctMeaning || '').trim(),
    });
}

function hydrateHistoryOptionMeanings(row, feedback, word) {
    const snapshot = validChineseMeanings(row?.option_meanings);
    if (snapshot) return snapshot;
    const cached = Array.isArray(feedback?.option_meanings)
        ? feedback.option_meanings.map(value => String(value || '').trim())
        : [];
    const answerIndex = 'ABCD'.indexOf(String(row?.correct_answer || '').trim().toUpperCase());
    if (cached.length === 4 && answerIndex >= 0 && hasMeaningfulChineseMeaning(word?.meaning_zh)) {
        cached[answerIndex] = String(word.meaning_zh).trim();
    }
    return validChineseMeanings(cached) || [];
}

function toHistoryQuestion(row, feedback = {}, word = {}) {
    const type = Number(row?.question_type) || 1;
    const question = String(row?.question_text || '').trim();
    const options = Array.isArray(row?.options) ? row.options.map(value => String(value || '').trim()).filter(Boolean) : [];
    const senseChoice = type === 4 && options.length > 0;
    const correctAnswer = String(row?.correct_answer || '').trim();
    const optionMeanings = type === 4 ? [] : hydrateHistoryOptionMeanings(row, feedback, word);
    const contextCN = type === 4 ? '' : [row?.context_zh, row?.contextCN, feedback?.context_zh, word?.context_zh]
        .map(value => String(value || '').trim())
        .find(value => hasCompleteChineseContext(question, value, word?.meaning_zh)) || '';
    const missingFields = type === 4 ? [
        ...(String(row?.word_snapshot || '').trim() ? [] : ['word_snapshot']),
        ...(senseChoice && options.length !== 4 ? ['options'] : []),
        ...((senseChoice ? /^[A-D]$/.test(correctAnswer) : !!correctAnswer) ? [] : ['correct_answer']),
    ] : [
        ...(question ? [] : ['question_text']),
        ...(options.length ? [] : ['options']),
        ...(optionMeanings.length === 4 ? [] : ['option_meanings']),
        ...(contextCN ? [] : ['context_zh']),
    ];
    const answer = toHistoryAnswer(row);
    return {
        assessmentId: String(row?.id || '').trim(),
        meaningId: String(row?.word_id || '').trim(),
        word: String(row?.word_snapshot || '').trim(),
        question: question || (type === 4 ? senseChoice ? '请选择这个单词对应的中文释义。' : '请写出这个单词的中文释义。' : '这是一条早期考核记录，当时没有保存完整题目。答题结果仍然保留。'),
        type,
        ...(type === 4 ? {answerMode:senseChoice ? 'sense_choice' : 'cn_meaning'} : {}),
        contextCN,
        options,
        optionMeanings,
        ...(row?.teaching_analysis ? {teachingAnalysis:row.teaching_analysis} : {}),
        yourAnswer: answer.option,
        confidence: answer.confidence,
        correctAnswer,
        isCorrect: String(row?.is_correct || '').trim().toLowerCase() === 'correct',
        contentState: missingFields.length ? 'legacy_incomplete' : 'complete',
        missingFields,
    };
}

async function getQuizHistoryWithClient(client, username, mode = 'real') {
    const normalizedMode = normalizeAssessmentMode(mode);
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return [];
    const rawRows = await fetchAllRows(
        () => {
            let query = client
                .from('assessments')
                .select('*')
                .eq('user_id', user.id)
                .in('is_correct', ['correct', 'wrong'])
                .order('assessed_at', { ascending: true })
                .order('id', { ascending: true });
            if (normalizedMode === 'real') query = query.neq('is_real_assessment', false);
            return query;
        },
        'getQuizHistory.assessments'
    );
    const modeRows = decorateAssessmentRows(rawRows, user)
        .filter(row => {
            if (!isSubmittedHistoryAssessment(row)) return false;
            const rowMode = row.assessment_kind === 'practice' ? 'practice' : getAssessmentMode(row.test_id);
            if (rowMode !== normalizedMode) return false;
            if (normalizedMode === 'real' && row.is_real_assessment === false) return false;
            return Boolean(String(row.test_id || '').trim());
        });
    if (!modeRows.length) return [];
    const [feedback, wordsById] = await Promise.all([
        getHistoryQuestionFeedbackWithClient(client, modeRows),
        getWordsByIdWithClient(client, modeRows.map(row => row.word_id)),
    ]);
    const groups = new Map();
    for (const row of modeRows) {
        const testId = String(row.test_id || '').trim();
        if (!groups.has(testId)) {
            groups.set(testId, { testId, mode: normalizedMode, time: 0, questions: [], correct: 0, total: 0, ...(row.source_test_id ? {sourceTestId:row.source_test_id} : {}) });
        }
        const group = groups.get(testId);
        const timestamp = Date.parse(String(row.assessed_at || row.created_at || '')) || 0;
        if (!group.time || (timestamp && timestamp < group.time)) group.time = timestamp;
        const feedbackKey = historyFeedbackKey(row);
        const exactFeedback = feedback.byId.get(String(row.source_question_id || '').trim());
        const question = toHistoryQuestion(row, exactFeedback || feedback.byKey.get(feedbackKey), wordsById.get(row.word_id));
        group.questions.push(question);
        group.total++;
        if (question.isCorrect) group.correct++;
    }
    return [...groups.values()].map(group=>{
        const first=group.sourceTestId ? groups.get(group.sourceTestId) : null;
        return first ? {...group,firstResult:{correct:first.correct,total:first.total}} : group;
    }).sort((left, right) => right.time - left.time);
}

function decorateAssessmentRows(rows, user) {
    return (rows || []).map((row) => ({
        ...row,
        username: user?.username || row.username || '',
        username_key: user?.username_key || row.username_key || '',
        correctness: row.is_correct,
        timestamp: row.assessed_at,
    }));
}

async function getAssessmentsForTestWithClient(client, username, testId) {
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return [];
    const rows = await fetchAllRows(
        () => client
            .from('assessments')
            .select('*')
            .eq('user_id', user.id)
            .eq('test_id', requireTestId(testId))
            .order('assessed_at', { ascending: true })
            .order('id', { ascending: true }),
        'getAssessmentsForTest'
    );
    return decorateAssessmentRows(rows, user);
}

async function getMasteryAssessmentsForWordsWithClient(client, username, sourceWordRecordIds = []) {
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return [];
    const ids = [...new Set((sourceWordRecordIds || []).map(id => String(id || '').trim()).filter(Boolean))];
    if (!ids.length) return [];
    const rows = await fetchAllRows(
        () => client
            .from('assessments')
            .select('*')
            .eq('user_id', user.id)
            .in('source_word_record_id', ids)
            .order('assessed_at', { ascending: true })
            .order('id', { ascending: true }),
        'getMasteryAssessmentsForWords'
    );
    return decorateAssessmentRows(rows, user);
}

async function getAssessmentsByTestIdWithClient(client, testId) {
    const rows = await fetchAllRows(
        () => client
            .from('assessments')
            .select('*')
            .eq('test_id', requireTestId(testId))
            .order('assessed_at', { ascending: true })
            .order('id', { ascending: true }),
        'getAssessmentsByTestId'
    );
    if (!rows.length) return [];
    const users = await fetchAllRows(
        () => client.from('users').select('*').in('id', [...new Set(rows.map(row => row.user_id).filter(Boolean))]),
        'getAssessmentsByTestId.users'
    );
    const usersById = new Map(users.map(user => [user.id, user]));
    return rows.map(row => ({
        ...row,
        username: usersById.get(row.user_id)?.username || '',
        username_key: usersById.get(row.user_id)?.username_key || '',
        correctness: row.is_correct,
        timestamp: row.assessed_at,
    }));
}

async function getPartsOfSpeechByWordIdWithClient(client, wordIds) {
    const uniqueIds = [...new Set((wordIds || []).filter(Boolean))];
    if (!uniqueIds.length) return new Map();
    const batches = [];
    for (let offset = 0; offset < uniqueIds.length; offset += 100) {
        const batch = uniqueIds.slice(offset, offset + 100);
        batches.push(fetchAllRows(
            () => client
                .from('word_parts_of_speech')
                .select('word_id, position, parts_of_speech(code, display_name)')
                .in('word_id', batch)
                .order('position', { ascending: true }),
            'getWordsForUser.partsOfSpeech'
        ));
    }
    const rows = (await Promise.all(batches)).flat();
    const byWordId = new Map();
    for (const row of rows) {
        const part = row.parts_of_speech;
        const value = part?.display_name || part?.code || '';
        if (!value) continue;
        if (!byWordId.has(row.word_id)) byWordId.set(row.word_id, []);
        byWordId.get(row.word_id).push(value);
    }
    return byWordId;
}

async function getWordsById(wordIds) {
    return getWordsByIdWithClient(supabase, wordIds);
}

async function getWordsByIdWithClient(client, wordIds) {
    const uniqueIds = [...new Set(wordIds.filter(Boolean))];
    if (!uniqueIds.length) return new Map();
    const batches = [];
    for (let offset = 0; offset < uniqueIds.length; offset += 100) {
        const batch = uniqueIds.slice(offset, offset + 100);
        batches.push(fetchAllRows(
            () => client
                .from('words')
                .select('id, feishu_record_id, word, meaning_zh, context_zh, user_id, mastery_status, question_generation_version, deleted_at')
                .in('id', batch),
            'getQuestionCache.words'
        ));
    }
    const rows = (await Promise.all(batches)).flat();
    return new Map(rows.map((row) => [row.id, row]));
}

function toQuestionCacheStatusRecord(row, { user, word }) {
    const sourceWordRecordId = row.source_word_record_id || word?.feishu_record_id || row.word_id || '';
    return {
        record_id: row.feishu_record_id || row.id || '',
        fields: {
            user: user?.username || '',
            word_record_id: sourceWordRecordId,
            word: word?.word || row.word || '',
            level: row.level || '',
            round_type: row.round_type || 'primary',
            quality_status: row.quality_status || 'pending',
            ai_audit_status: row.ai_audit_status || '',
            source_version: row.source_version || '',
            cache_state: row.cache_state || 'active',
            variant_slot: Number(row.variant_slot || 1),
            question_fingerprint: row.question_fingerprint || '',
            available_from: row.available_from || null,
            question_type: row.question_type || '',
            question_text: row.question_text || '',
            context_cn: row.context_zh || '',
            suffix: row.suffix || '',
            options: JSON.stringify(row.options || []),
            answer: row.answer || '',
            option_meanings: JSON.stringify(row.option_meanings || []),
            teaching_analysis: row.teaching_analysis || null,
            correct_meaning: row.correct_meaning || '',
            used_count: Number(row.used_count || 0),
            generated_at: toMillis(row.generated_at || row.created_at),
        },
    };
}

async function toQuestionCacheStatusRecordsWithClient(client, user, rows) {
    const wordsById = await getWordsByIdWithClient(client, rows.map(row => row.word_id));
    return rows.map(row => toQuestionCacheStatusRecord(row, {
        user,
        word: wordsById.get(row.word_id),
    }));
}

function defaultGameState() {
    return {
        minutes: 0,
        claimIds: [],
        garden: {
            hearts: 0,
            feed: 0,
            outfit: '草帽',
            visits: 0,
            lastAction: 'idle',
            lastGain: {},
        },
    };
}

function normalizeGameState(value = {}) {
    const fallback = defaultGameState();
    const garden = value.garden && typeof value.garden === 'object' ? value.garden : {};
    return {
        minutes: Math.max(0, Math.floor(Number(value.minutes) || 0)),
        claimIds: Array.isArray(value.claimIds) ? [...new Set(value.claimIds.map(item => String(item || '').trim()).filter(Boolean))] : [],
        garden: {
            ...fallback.garden,
            ...garden,
            hearts: Math.max(0, Number(garden.hearts) || 0),
            feed: Math.max(0, Number(garden.feed) || 0),
            visits: Math.max(0, Number(garden.visits) || 0),
        },
    };
}

function syncStateError(code) {
    const error = new Error(code);
    error.code = code;
    error.statusCode = 409;
    return error;
}

async function getGameStateWithClient(client, username) {
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return { ...defaultGameState(), revision: null };
    const { data, error } = await client.from('game_states')
        .select('game_time_minutes, reward_claim_ids, garden_state, updated_at')
        .eq('user_id', user.id).maybeSingle();
    ensureNoError(error, 'getGameState');
    return {
        ...normalizeGameState({ minutes: data?.game_time_minutes, claimIds: data?.reward_claim_ids, garden: data?.garden_state }),
        revision: data?.updated_at || null,
    };
}

async function saveGameStateWithClient(client, username, value) {
    if (!value || !Object.prototype.hasOwnProperty.call(value, 'baseRevision')) throw syncStateError('SYNC_VERSION_REQUIRED');
    const user = await requireUserByUsername(client, username);
    const state = normalizeGameState(value);
    const existing = await client.from('game_states').select('user_id, updated_at')
        .eq('user_id', user.id).maybeSingle();
    ensureNoError(existing.error, 'saveGameState.lookup');
    const revision = existing.data?.updated_at || null;
    if (value.baseRevision !== revision) throw syncStateError('GAME_STATE_CONFLICT');
    const nextRevision = new Date(Math.max(Date.now(), (Date.parse(revision) || 0) + 1)).toISOString();
    const payload = { user_id: user.id, game_time_minutes: state.minutes,
        reward_claim_ids: state.claimIds, garden_state: state.garden, updated_at: nextRevision };
    const query = existing.data
        ? client.from('game_states').update(payload).eq('user_id', user.id).eq('updated_at', revision)
        : client.from('game_states').insert(payload);
    const { data, error } = await query.select('user_id, updated_at').maybeSingle();
    if (error?.code === '23505') throw syncStateError('GAME_STATE_CONFLICT');
    ensureNoError(error, 'saveGameState');
    if (!data) throw syncStateError('GAME_STATE_CONFLICT');
    return { ...state, revision: data.updated_at || nextRevision };
}

async function creditGameRewardWithClient(client, username, testId, reward) {
    if (!isRealAssessment(testId) || !reward?.eligible || !Number(reward.minutes)) return getGameStateWithClient(client, username);
    for (let attempt = 0; attempt < 4; attempt += 1) {
        const state = await getGameStateWithClient(client, username);
        if (state.claimIds.includes(testId)) return state;
        try {
            return await saveGameStateWithClient(client, username, { ...state,
                minutes: Math.max(0, state.minutes + Number(reward.minutes)),
                claimIds: [...state.claimIds, testId], baseRevision: state.revision });
        } catch (error) {
            if (error.code !== 'GAME_STATE_CONFLICT') throw error;
        }
    }
    throw syncStateError('GAME_STATE_CONFLICT');
}
async function getQuestionCacheStatusWithClient(client, username) {
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return { configured: true, total: 0, ready: 0, byLevel: {}, byRoundType: {} };
    const [rows, wordRows, assessmentRows, displayRows, jobRows] = await Promise.all([
        fetchAllRows(
            () => client
                .from('question_cache')
                .select(QUESTION_CACHE_SELECT_COLUMNS)
                .eq('user_id', user.id)
                .neq('cache_state', 'retired')
                .order('generated_at', { ascending: true })
                .order('id', { ascending: true }),
            'getQuestionCacheStatus'
        ),
        getQuizWordsForUserWithClient(client, username, undefined, { user }),
        getQuizAssessmentsForUserWithClient(client, username, { user }),
        getFormalDisplayEventsForUserWithClient(client, username, { user }),
        fetchAllRows(
            () => client.from('question_generation_jobs').select('id, user_id, word_id, word_version, status, reason, attempt_count, next_attempt_at, last_error_code, rejection_reasons, created_at, updated_at').eq('user_id', user.id).order('created_at', { ascending: true }),
            'getQuestionCacheStatus.jobs'
        ),
    ]);
    const wordsById = new Map(wordRows.map(row => [String(row.id || ''), row]));
    const statusRows = rows.map(row => toQuestionCacheStatusRecord(row, {
        user,
        word: wordsById.get(String(row.word_id || '')),
    }));
    const sourceRecordIdByWordId = new Map(
        wordRows.map(row => [String(row.id || ''), String(row.feishu_record_id || row.id || '')])
    );
    const wordRecords = wordRows.map(row => toFeishuWordRecord(row, { username: user.username }));
    const assessmentRecords = assessmentRows.map(row => toFeishuAssessmentRecord(row, {
        username: user.username,
        sourceRecordIdByWordId,
    }));
    const displayEvents = displayRows.map(row => normalizeFormalDisplayEvent(row, {
        username: user.username,
        sourceRecordIdByWordId,
    }));
    const cacheRecords = rows.map(row => {
        const word = wordsById.get(String(row.word_id || ''));
        return toFeishuCacheRow({
            ...row,
            word: row.word || word?.word || '',
            source_word_record_id: row.source_word_record_id || word?.feishu_record_id || word?.id || row.word_id,
        }, { username: user.username });
    });
    const now = Date.now();
    const eligibleReadyMeaningsByLevel = countEligibleReadyMeaningsByLevel({
        cacheRows: cacheRecords,
        wordRecords,
        assessmentRecords,
        displayEvents,
        userId: user.username,
        levels: LEVELS,
        now,
        minAgeMs: WORD_QUIZ_COOLDOWN_MS,
    });
    const generation = summarizeQuestionGenerationJobs(classifyGenerationJobs(jobRows, wordRows));
    const eligibleReadyMeanings = Number(
        eligibleReadyMeaningsByLevel[normalizeLearningLevel(user.learning_level || DEFAULT_LEARNING_LEVEL)] || 0
    );

    return {
        configured: true,
        ...summarizeCacheStatus(statusRows),
        eligibleReadyMeanings,
        eligibleReadyMeaningsByLevel,
        generation,
        learning: summarizeQuizLearningAvailability({ wordRecords, assessmentRecords, displayEvents, userId: user.username, now, minAgeMs: WORD_QUIZ_COOLDOWN_MS }),
        readiness: summarizeUserQuestionReadiness({
            readyCount: eligibleReadyMeanings,
            jobs: jobRows,
            words: wordRows,
        }),
    };
}

async function getReadyQuestionCacheCountForLevelWithClient(client, userId, level) {
    const { data, error } = await client
        .from('question_cache')
        .select('id')
        .eq('user_id', userId)
        .eq('level', normalizeLearningLevel(level))
        .eq('quality_status', 'ready')
        .eq('ai_audit_status', 'approved')
        .in('cache_state', ['active', 'reserved_next_day'])
        .limit(10);
    ensureNoError(error, 'getUserLearningSettings.questionCache');
    return Array.isArray(data) ? data.length : 0;
}

async function getUserLearningSettingsWithClient(client, username) {
    const user = await requireUserByUsername(client, username);
    const settings = buildLearningSettingsFromUser(user);
    const readyForLevel = await getReadyQuestionCacheCountForLevelWithClient(
        client,
        user.id,
        settings.learningLevel
    );
    return {
        ...settings,
        questionCacheStatus: readyForLevel >= 10 ? 'ready' : (readyForLevel > 0 ? 'partial' : 'not_started'),
    };
}


async function isMigratedUnassignedVocabularyLevelRepair(client, user, currentLevel, nextLevel) {
    if (currentLevel !== ELEMENTARY_LEVEL || nextLevel === ELEMENTARY_LEVEL) return false;
    const rows = await fetchAllRows(
        () => client
            .from('words')
            .select('id, level').is('deleted_at', null)
            .eq('user_id', user.id)
            .order('entered_at', { ascending: true })
            .order('id', { ascending: true }),
        'updateUserLearningSettings.migratedWords'
    );
    const levelCounts = rows.reduce((counts, row) => {
        const rowLevel = normalizeOptionalLearningLevel(row.level);
        if (!rowLevel) counts.unassigned += 1;
        else if (rowLevel === nextLevel) counts.target += 1;
        else if (rowLevel === currentLevel) counts.current += 1;
        return counts;
    }, { unassigned: 0, target: 0, current: 0 });
    const allRowsUnassignedOrTarget = rows.every(row => {
        const rowLevel = normalizeOptionalLearningLevel(row.level);
        return !rowLevel || rowLevel === nextLevel;
    });
    const targetLevelDominatesCurrent = levelCounts.target >= 10 && levelCounts.target > levelCounts.current;
    return rows.length > 0 && (allRowsUnassignedOrTarget || targetLevelDominatesCurrent);
}
async function updateUserLearningSettingsWithClient(client, username, requestedLevel, options = {}) {
    const bypassCooldown = Boolean(options?.bypassCooldown);
    const clearCooldown = Boolean(options?.clearCooldown);
    const user = await requireUserByUsername(client, username);
    const now = Date.now();
    const hasStoredLearningLevel = Boolean(user.learning_level);
    const currentLevel = normalizeLearningLevel(user.learning_level || DEFAULT_LEARNING_LEVEL);
    const nextLevel = normalizeLearningLevel(requestedLevel);
    const levelChangedAt = user.level_changed_at ? toMillis(user.level_changed_at) : 0;
    const nextAllowedAt = levelChangedAt ? levelChangedAt + LEVEL_CHANGE_COOLDOWN_MS : now;
    if (!bypassCooldown && hasStoredLearningLevel && nextLevel !== currentLevel && levelChangedAt && now < nextAllowedAt) {
        const isMigrationRepair = await isMigratedUnassignedVocabularyLevelRepair(client, user, currentLevel, nextLevel);
        if (!isMigrationRepair) {
            return {
                success: false,
                error: 'cooldown',
                settings: {
                    ...buildLearningSettingsFromUser(user, { now }),
                    nextLevelChangeAt: nextAllowedAt,
                    canChangeLevel: false,
                },
            };
        }
    }
    const changed = !hasStoredLearningLevel || nextLevel !== currentLevel;
    const payload = {
        learning_level: nextLevel,
        ...(clearCooldown
            ? { level_changed_at: null }
            : (changed ? { level_changed_at: new Date(now).toISOString() } : {})),
    };
    const { data, error } = await client
        .from('users')
        .update(payload)
        .eq('id', user.id)
        .select('id, username, username_key, learning_level, level_changed_at')
        .single();
    ensureNoError(error, 'updateUserLearningSettings');
    if (changed) {
        // Historical challenges retain foreign-key references to these rows.
        if (bypassCooldown) {
            const otherLevels = LEVELS.filter(level => level !== nextLevel);
            if (otherLevels.length > 0) {
                const { error: retirementError } = await client.from('question_cache')
                    .update({ cache_state: 'retired' })
                    .eq('user_id', user.id)
                    .in('level', otherLevels);
                ensureNoError(retirementError, 'updateUserLearningSettings.retireCache');
            }
            const { error: resetJobError } = await client.from('question_generation_jobs')
                .update({
                    status: 'pending',
                    attempt_count: 0,
                    next_attempt_at: new Date(now).toISOString(),
                    generation_checkpoint: {},
                })
                .eq('user_id', user.id)
                .eq('status', 'retry_wait');
            ensureNoError(resetJobError, 'updateUserLearningSettings.resetRetryJobs');
        } else {
            const { error: retirementError } = await client.from('question_cache')
                .update({ cache_state: 'retired' }).eq('user_id', user.id);
            ensureNoError(retirementError, 'updateUserLearningSettings.retireCache');
        }
    }
    return {
        success: true,
        settings: {
            ...buildLearningSettingsFromUser(data, { now }),
            questionCacheStatus: changed ? 'building' : 'not_started',
        },
    };
}

async function getQuestionCacheDiagnosticsWithClient(client, username) {
    const user = username ? await getUserByUsernameWithClient(client, username) : null;
    const rows = await fetchAllRows(
        () => {
            let query = client
                .from('question_cache')
                .select('*')
                .order('generated_at', { ascending: true })
                .order('id', { ascending: true });
            if (user) query = query.eq('user_id', user.id);
            return query;
        },
        'getQuestionCacheDiagnostics'
    );
    const userRows = user ? [user] : await fetchAllRows(
        () => client.from('users').select('id, username, username_key, learning_level'),
        'getQuestionCacheDiagnostics.users'
    );
    const jobRows = await fetchAllRows(
        () => {
            let query = client.from('question_generation_jobs').select('*').order('created_at', { ascending: true });
            if (user) query = query.eq('user_id', user.id);
            return query;
        },
        'getQuestionCacheDiagnostics.jobs'
    );
    const usersById = new Map(userRows.map(row => [row.id, row]));
    const wordsById = await getWordsByIdWithClient(client, [...rows, ...jobRows].map(row => row.word_id));
    const generation = summarizeQuestionGenerationJobs(classifyGenerationJobs(jobRows, [...wordsById.values()]));
    const groups = new Map();
    for (const row of rows) {
        const rowUser = usersById.get(row.user_id);
        const statusRecord = toQuestionCacheStatusRecord(row, {
            user: rowUser,
            word: wordsById.get(row.word_id),
        });
        const fields = statusRecord.fields;
        const key = `${String(fields.user || '').trim().toLowerCase()}::${fields.level}::${fields.round_type}`;
        if (!groups.has(key)) {
            groups.set(key, {
                userId: fields.user,
                level: fields.level,
                roundType: fields.round_type,
                type1Ready: 0,
                type2Ready: 0,
                type3Ready: 0,
                totalReady: 0,
            });
        }
        if (getCacheQuestionReadinessIssues(statusRecord).length) continue;
        const group = groups.get(key);
        const type = Number(fields.question_type);
        if (type === 1) group.type1Ready += 1;
        if (type === 2) group.type2Ready += 1;
        if (type === 3) group.type3Ready += 1;
        group.totalReady += 1;
    }
    const results = [...groups.values()]
        .map(group => ({
            ...group,
            selectedReady: Math.min(group.totalReady, 10),
            quotaCanBeMet: group.totalReady >= 10,
            willUseFallback: false,
        }))
        .sort((a, b) =>
            String(a.userId).localeCompare(String(b.userId)) ||
            String(a.level).localeCompare(String(b.level)) ||
            String(a.roundType).localeCompare(String(b.roundType))
        );
    return { configured: true, results, generation };
}

async function getQuestionCache(username, level, roundType, options) {
    return getQuestionCacheWithClient(supabase, username, level, roundType, options);
}

async function getQuestionCacheWithClient(client, username, level, roundType, options = {}) {
    const user = await resolveOptionalPreloadedUser(client, username, options);
    if (!user) return [];
    const effectiveLevel = normalizeOptionalLearningLevel(level);
    const rows = await fetchAllRows(
        () => {
            let query = client
                .from('question_cache')
                .select(QUESTION_CACHE_SELECT_COLUMNS)
                .eq('user_id', user.id)
                .eq('quality_status', 'ready')
                .neq('cache_state', 'retired')
                .order('used_count', { ascending: true })
                .order('generated_at', { ascending: true })
                .order('id', { ascending: true });
            if (effectiveLevel) query = query.eq('level', effectiveLevel);
            if (roundType) query = query.eq('round_type', roundType);
            return query;
        },
        'getQuestionCache'
    );
    const fingerprintedRows = rows.filter(row => String(row.question_fingerprint || '').trim());
    const preloadedWords = options && Object.prototype.hasOwnProperty.call(options, 'words')
        ? await options.words
        : null;
    const wordsById = Array.isArray(preloadedWords)
        ? new Map(preloadedWords.filter(word => word && !word.deleted_at).map(word => [word.id, word]))
        : await getWordsByIdWithClient(client, fingerprintedRows.map((row) => row.word_id));
    return fingerprintedRows
        .filter(row => Array.isArray(preloadedWords)
            ? wordsById.has(row.word_id)
            : !wordsById.get(row.word_id)?.deleted_at)
        .map((row) => {
            const word = wordsById.get(row.word_id);
            return {
                ...row,
                username: user.username,
                username_key: user.username_key,
                word: word?.word || '',
                word_feishu_record_id: word?.feishu_record_id || '',
                source_word_record_id: row.source_word_record_id || word?.feishu_record_id || row.word_id,
            };
        });
}

function hasChineseText(value) {
    return /[\u3400-\u9fff]/.test(String(value || ''));
}

function cleanChineseMeaningForCache(word) {
    const meaning = String(word?.meaning_zh || '').trim();
    return hasChineseText(meaning) ? meaning : '';
}

function stableWordOffset(word, size) {
    if (!size) return 0;
    let hash = 0;
    for (const char of String(word || '')) {
        hash = ((hash * 31) + char.charCodeAt(0)) >>> 0;
    }
    return hash % size;
}

async function buildOptionMeanings({ optionWords, correctWord, correctMeaning, context, translateWords, knownMeanings = null, repairFeedback = [] }) {
    const known = knownMeanings && typeof knownMeanings === 'object' ? knownMeanings : {};
    const knownValue = option => String(known[option] || Object.entries(known).find(([key]) => key.toLowerCase() === option.toLowerCase())?.[1] || '').trim();
    // Reuse only glosses retained by this question's current translation checkpoint.
    const missingWords = optionWords.filter(option =>
        !hasMeaningfulChineseMeaning(knownValue(option))
        && (option !== correctWord || !hasMeaningfulChineseMeaning(correctMeaning))
    );
    const translated = missingWords.length ? await translateWords(missingWords,{repairFeedback,context,correctWord,correctMeaning,optionWords}) : {};
    const meanings = optionWords.map(option =>
        option === correctWord
            ? String(translated?.[option] || translated?.[option.toLowerCase()] || correctMeaning || '').trim()
            : String(knownValue(option) || translated?.[option] || translated?.[option.toLowerCase()] || '').trim()
    );
    return meanings.every(hasMeaningfulChineseMeaning) ? meanings : null;
}
function rotateFallbackDistractors(pool, word) {
    const offset = stableWordOffset(word, pool.length);
    return [...pool.slice(offset), ...pool.slice(0, offset)];
}

async function buildType3CacheQuestionRowsForWord() {
    return [];
}
function countDistractorOverlap(left, right) {
    const rightSet = new Set((right || []).map(value => String(value || '').trim().toLowerCase()));
    return (left || []).filter(value => rightSet.has(String(value || '').trim().toLowerCase())).length;
}
async function buildType1CacheRow({ user, word, level, context, distractors, slot, now, translateWords, translateContext, semanticAudit, requireSemanticAudit = false, requireTeachingAnalysis = false, reportRejection = () => {}, variantCheckpoint = {}, saveVariantCheckpoint = async () => {}, knownDistractorMeanings = null }) {
    requireTeachingAnalysis = requireTeachingAnalysis || semanticAudit === auditUniqueAnswer;
    const wordText = String(word.word || '').trim().toLowerCase();
    const meaning = word.meaning_zh || word.meaning_en || wordText;
    let state = { ...(variantCheckpoint.context && variantCheckpoint.context !== context
        ? invalidateVariantFromStage(variantCheckpoint,'context') : variantCheckpoint), slot, context };
    const printedTarget = state.targetForm || wordText;
    const blankedContext = blankWordInContext(state.context, printedTarget);
    const approvedDistractors = uniqueWords(state.distractors || distractors || [], wordText)
        .filter(value=>value.toLowerCase()!==printedTarget.toLowerCase()).slice(0, 3);
    if (approvedDistractors.length < 3) {
        reportRejection('insufficient_distractors');
        await saveVariantCheckpoint(invalidateVariantFromStage(state, 'distractors'));
        return null;
    }
    const displayWord = formatOptionSurface(targetSurface(context, printedTarget), blankedContext);
    const expectedWords = [displayWord, ...approvedDistractors.map(value => formatOptionSurface(value, blankedContext))];
    if (state.optionWords || state.options || state.answer) {
        const words = Array.isArray(state.optionWords) ? state.optionWords : [];
        const options = Array.isArray(state.options) ? state.options : [];
        const sameWords = words.length === 4 && new Set(words).size === 4
            && expectedWords.every(word => words.includes(word));
        const sameLayout = options.length === 4 && options.every((option, index) =>
            option === String.fromCharCode(65 + index) + '. ' + words[index]
        ) && state.answer === String.fromCharCode(65 + words.indexOf(displayWord));
        if (!sameWords || !sameLayout) state = invalidateVariantFromStage(state, 'option_layout');
    }
    state.distractors = approvedDistractors;
    await saveVariantCheckpoint(state);
    const optionWords = Array.isArray(state.optionWords) && state.optionWords.length === 4
        ? [...state.optionWords]
        : shuffled(expectedWords);
    const letters = ['A', 'B', 'C', 'D'];
    const answer = state.answer || letters[optionWords.indexOf(displayWord)];
    const options = Array.isArray(state.options) && state.options.length === 4
        ? [...state.options]
        : optionWords.map((option, index) => letters[index] + '. ' + option);
    Object.assign(state,{optionWords,options,answer});
    if (typeof semanticAudit?.auditOptions==='function') {
        const input={word:wordText,targetMeaning:meaning,level,context:blankedContext,options,answer};
        const review=state.optionReview?.approved && state.optionReview.optionFingerprint===optionFingerprint(input)
            ? state.optionReview : await semanticAudit.auditOptions(input);
        if (!review.approved) {
            reportRejection(review.code || 'semantic_audit_unavailable');
            state.repairFeedback=[{code:review.code,reason:review.reason,evidence:review.repairEvidence || review.optionJudgments || [],rejectedVersion:{context:state.context,options}}];
            const alternatives=(review.validLetters || []).filter(letter=>letter!==answer).map(letter=>optionWords['ABCD'.indexOf(letter)]).filter(Boolean);
            state.hardExcludedDistractors=[...new Set([...(state.hardExcludedDistractors || []),...alternatives.map(value=>value.toLowerCase())])];
            const stage=['semantic_non_unique','semantic_expected_mismatch','surface_context'].includes(review.code) ? 'context'
                : review.status==='unavailable' || ['semantic_evidence_invalid','semantic_audit_uncertain'].includes(review.code) ? 'semantic_audit' : 'distractors';
            if (stage==='context') state.rejectedContexts=[...(state.rejectedContexts || []),blankedContext];
            state.levelFitRepairStage=stage;
            await saveVariantCheckpoint(invalidateVariantFromStage(state,stage));
            return null;
        }
        state.optionReview=review;
        await saveVariantCheckpoint(state);
    }
    if (semanticAudit?.contentPolicy && state.optionMeaningsPolicy !== CONTENT_REVIEW_POLICY) {
        state = invalidateVariantFromStage(state,'option_meanings');
        knownDistractorMeanings = null;
    }
    const optionMeanings = Array.isArray(state.optionMeanings) && state.optionMeanings.length === 4
        ? [...state.optionMeanings]
        : await buildOptionMeanings({
            optionWords,
            correctWord: displayWord,
            correctMeaning: String(meaning || wordText),
            context: blankedContext,
            translateWords,
            knownMeanings: knownDistractorMeanings,
            repairFeedback: state.repairFeedback || [],
        });
    if (!optionMeanings) { reportRejection('bad_option_meanings'); return null; }
    const contextTranslation = state.contextTranslation || (typeof translateContext === 'function'
        ? String(await translateContext(state.context,{repairFeedback:state.repairFeedback || [],previousTranslation:state.rejectedTranslation || null}) || '').trim()
        : '');
    if (!contextTranslation) { reportRejection('context_translation_missing'); return null; }
    Object.assign(state, { optionWords, options, answer, optionMeanings, contextTranslation, optionMeaningsPolicy:CONTENT_REVIEW_POLICY });
    await saveVariantCheckpoint(state);

    const row = {
        user_id: user.id,
        word_id: word.id,
        source_word_record_id: word.feishu_record_id || word.id,
        level,
        round_type: 'primary',
        quality_status: 'ready',
        question_type: '1',
        question_text: blankedContext,
        context_zh: contextTranslation,
        suffix: null,
        options,
        answer,
        option_meanings: optionMeanings,
        correct_meaning: optionMeanings[optionWords.indexOf(displayWord)] || String(meaning || ''),
        ai_audit_status: 'skipped',
        source_version: 'supabase-contextual-variant-v2',
        used_count: 0,
        generated_at: toIsoString(now),
        last_used_at: null,
        ...buildInitialVariantMetadata({ slot, now }),
    };
    row.question_fingerprint = fingerprintQuestion(row, word.id);
    const statusRecord = toQuestionCacheStatusRecord(row, { user, word });
    const localIssues = state.localValidated === true
        ? []
        : getCacheQuestionReadinessIssues(statusRecord, { requireAiAudit: false });
    if (localIssues.length) {
        localIssues.forEach(reportRejection);
        await saveVariantCheckpoint(invalidateVariantFromStage(
            state,
            checkpointInvalidationStageForIssues(localIssues)
        ));
        return null;
    }
    state.localValidated = true;
    await saveVariantCheckpoint(state);
    if (typeof semanticAudit !== 'function') {
        if (requireSemanticAudit) reportRejection('semantic_audit_unavailable');
        return requireSemanticAudit ? null : row;
    }

    const auditInput = {word:wordText,context:blankedContext,options,answer,optionMeanings,level,contextCN:contextTranslation,targetMeaning:meaning};
    const requiredAuditMethod = semanticAudit.auditMethod;
    const reusableAudit = state.audit && (displayWord.toLowerCase() === wordText || state.audit.targetFormVerified === true)
        && (!requireTeachingAnalysis || !getTeachingAnalysisIssues(auditInput,state.audit.teachingAnalysis).length)
        && (!requiredAuditMethod || (state.audit.auditMethod === requiredAuditMethod
            && state.audit.inputFingerprint === require('./teaching-analysis').semanticAuditInputFingerprint(auditInput)))
        && (!semanticAudit.senseAware || (state.audit?.senseVerified === true && state.audit.senseFingerprint === require('./teaching-analysis').semanticSenseFingerprint(auditInput)))
        && (!semanticAudit.surfacePolicy || hasCurrentSurfaceEvidence(auditInput,state.audit.teachingAnalysis?.surface))
        && (!semanticAudit.contentPolicy || hasCurrentContentReview(auditInput,state.audit.teachingAnalysis?.contentReview))
        && (!semanticAudit.levelFitPolicy || hasCurrentLevelFit(auditInput,state.audit.levelFit || state.audit.teachingAnalysis?.levelFit));
    const audit = (reusableAudit ? state.audit : null) || await semanticAudit({
        type: 1,
        word: wordText,
        level,
        context: blankedContext,
        options,
        answer,
        optionMeanings,
        contextCN: contextTranslation,
        targetMeaning: meaning,
        requireContentReview: Boolean(semanticAudit.contentPolicy),
        stemReview:state.stemReview, optionReview:state.optionReview,
    });
    const validLetters = Array.isArray(audit?.validLetters)
        ? [...new Set(audit.validLetters.map(value => String(value || '').trim().toUpperCase()))]
        : [];
    if (audit?.approved !== true || audit?.status !== 'approved'
        || validLetters.length !== 1 || validLetters[0] !== answer) {
        const unavailable = audit?.status === 'unavailable';
        reportRejection(unavailable ? 'semantic_audit_unavailable' : /^level_fit_/.test(audit?.code) ? audit.code : 'semantic_audit_rejected');
        if (!unavailable) {
            state.repairFeedback = [{code:audit.code,reason:audit.reason || audit.code,evidence:audit.repairEvidence || [],rejectedVersion:{context:state.context,options:state.options,translation:state.contextTranslation,optionMeanings:state.optionMeanings}}];
            if (audit.code==='content_translation') state.rejectedTranslation=state.contextTranslation;
            if (audit.rejectedDistractors?.length) state.hardExcludedDistractors = [...new Set([
                ...(state.hardExcludedDistractors || []),...audit.rejectedDistractors.map(value=>value.toLowerCase()),
            ])];
            if (['content_translation','content_option_meanings','content_option_overlap','content_review_missing'].includes(audit?.code)) {
                state.levelFitRepairStage = checkpointInvalidationStageForIssues([audit.code]);
                await saveVariantCheckpoint(invalidateVariantFromStage(state, checkpointInvalidationStageForIssues([audit.code])));
                return null;
            }
            if (audit?.code === 'surface_distractors') state.levelFitRepairStage = 'distractors';
            if (audit?.code === 'semantic_audit_surface_missing') state.levelFitRepairStage = 'semantic_audit';
            if (/^level_fit_/.test(audit?.code)) {
                state.levelFitRepairStage = checkpointInvalidationStageForIssues([audit.code]);
                state.levelFitFeedback = (audit.levelFit?.barriers || []).slice(0,8);
            }
            if (['semantic_non_unique','semantic_expected_mismatch','semantic_expected_sense_mismatch','level_fit_context','surface_context'].includes(audit?.code)) {
                await saveVariantCheckpoint({...invalidateVariantFromStage(state,'context'),
                    rejectedContexts:[...new Set([...(state.rejectedContexts || []),blankedContext])],
                    rejectedAlternatives:[...new Set([...(state.rejectedAlternatives || []),
                        ...validLetters.filter(letter=>letter!==answer).map(letter=>optionWords['ABCD'.indexOf(letter)]).filter(Boolean)])]});
            } else {
                await saveVariantCheckpoint(invalidateVariantFromStage(state,
                    ['semantic_evidence_invalid','semantic_audit_uncertain','level_fit_evidence_invalid','semantic_audit_surface_missing'].includes(audit?.code) ? 'semantic_audit' : 'distractors'));
            }
        }
        return null;
    }
    row.ai_audit_status = 'approved';
    row.source_version = buildAttestedQuestionSourceVersion('supabase-contextual-variant-v3');
    if (requiredAuditMethod) {
        if (audit.auditMethod !== requiredAuditMethod || audit.inputFingerprint !== require('./teaching-analysis').semanticAuditInputFingerprint(auditInput)) {
            reportRejection('semantic_audit_outdated');
            await saveVariantCheckpoint(invalidateVariantFromStage(state,'semantic_audit'));
            return null;
        }
        row.source_version += '|' + requiredAuditMethod;
    }
    if (semanticAudit.senseAware && (audit.senseVerified !== true || audit.senseFingerprint !== require('./teaching-analysis').semanticSenseFingerprint(auditInput))) {
        reportRejection('semantic_audit_sense_missing');
        await saveVariantCheckpoint(invalidateVariantFromStage(state,'semantic_audit'));
        return null;
    }
    const teachingAnalysis = audit.teachingAnalysis;
    if (semanticAudit.contentPolicy && !hasCurrentContentReview(auditInput,teachingAnalysis?.contentReview)) {
        reportRejection('content_review_missing');
        state.levelFitRepairStage = 'semantic_audit';
        await saveVariantCheckpoint(invalidateVariantFromStage(state,'semantic_audit'));
        return null;
    }
    if (teachingAnalysis?.contentReview) row.source_version += '|' + teachingAnalysis.contentReview.policy;
    if (semanticAudit.surfacePolicy && !hasCurrentSurfaceEvidence(auditInput,teachingAnalysis?.surface)) {
        reportRejection('semantic_audit_surface_missing');
        await saveVariantCheckpoint(invalidateVariantFromStage(state,'semantic_audit'));
        return null;
    }
    if (semanticAudit.levelFitPolicy && !hasCurrentLevelFit(auditInput,teachingAnalysis?.levelFit)) {
        reportRejection('level_fit_evidence_invalid');
        await saveVariantCheckpoint(invalidateVariantFromStage(state,'semantic_audit'));
        return null;
    }
    if (teachingAnalysis?.surface) row.source_version += '|' + teachingAnalysis.surface.policy;
    if (isSupportedLevel(level) && teachingAnalysis?.levelFit) row.source_version += '|' + levelPolicy(level);
    const teachingIssues = getTeachingAnalysisIssues({context:blankedContext,options,answer},teachingAnalysis);
    if (requireTeachingAnalysis && teachingIssues.length) {
        teachingIssues.forEach(reportRejection);
        await saveVariantCheckpoint(invalidateVariantFromStage(state,'semantic_audit'));
        return null;
    }
    if (!teachingIssues.length) {
        row.teaching_analysis = teachingAnalysis;
        row.source_version += '|' + TEACHING_ANALYSIS_POLICY;
    }
    const finalIssues = getCacheQuestionReadinessIssues(
        toQuestionCacheStatusRecord(row, { user, word }),
        { requireAiAudit: true }
    );
    if (finalIssues.length) return null;
    state.audit = audit;
    delete state.levelFitRepairStage;
    delete state.levelFitFeedback;
    delete state.repairFeedback;
    state.row = row;
    await saveVariantCheckpoint(state);
    return row;
}

async function persistTranslatedWordMeaning(client, word, meaning) {
    if (!client?.from || hasMeaningfulChineseMeaning(word?.meaning_zh)) return;
    let query = client
        .from('words')
        .update({ meaning_zh: meaning })
        .eq('id', word.id)
        .eq('user_id', word.user_id);
    query = word.meaning_zh === null || word.meaning_zh === undefined
        ? query.is('meaning_zh', null)
        : query.eq('meaning_zh', word.meaning_zh);
    const { data, error } = await query
        .select('id, meaning_zh')
        .maybeSingle();
    ensureNoError(error, 'questionGeneration.persistMeaningZh');
    if (!data) {
        const persistError = new Error('Translated word meaning could not be persisted');
        persistError.code = 'TRANSLATED_MEANING_PERSIST_FAILED';
        throw persistError;
    }
}

async function buildCacheQuestionRowsForWord({ client, job, user, word, level, roundType, now = Date.now(), generateDistractors, translateWords, translateContext, generateContext, semanticAudit, renewLease, requireSemanticAudit = false, requireTeachingAnalysis = false, allowPartialCandidates = false, reportRejection = () => {}, requiredCount = 2, approvedVariants = [], generationCheckpoint = null, saveGenerationCheckpoint = async () => {} }) {
    if (!isValidGenerationWord(word.word)) return [];
    const wordText = normalizeGenerationWord(word.word).toLowerCase();
    const targetCount = Math.max(1, Math.min(2, Number(requiredCount) || 2));
    const checkpoint = generationCheckpoint && typeof generationCheckpoint === 'object'
        ? generationCheckpoint
        : { variants: [] };
    if (semanticAudit?.questionPolicy && checkpoint.policyVersion!==QUESTION_POLICY) {
        for (const key of Object.keys(checkpoint)) delete checkpoint[key];
        Object.assign(checkpoint,{policyVersion:QUESTION_POLICY,variants:[]});
    }
    if (!Array.isArray(checkpoint.variants)) checkpoint.variants = [];
    // Anti-deadlock: after repeated failed attempts (5, 10, ...), clear accumulated feedback
    // on unfinished slots while keeping already approved variants intact so the model can try a fresh angle.
    const jobAttemptCount = Number(job?.attempt_count || 0);
    if (jobAttemptCount >= 5 && jobAttemptCount % 5 === 0) {
        checkpoint.variants = checkpoint.variants.filter(variant => Boolean(variant?.row));
        delete checkpoint.repairFeedback;
        delete checkpoint.rejectedContexts;
        delete checkpoint.rejectedAlternatives;
        delete checkpoint.hardExcludedDistractors;
        delete checkpoint.levelFitFeedback;
    }
    if (semanticAudit?.contentPolicy) checkpoint.variants = checkpoint.variants.map(variant=>retireTranslationCheckpoint(variant,true));
    const contextForms = new Map(checkpoint.variants.filter(v=>v.context && v.targetForm).map(v=>[v.context,v.targetForm]));
    const formFor = context => contextForms.get(context) || wordText;
    const usableContext = context => hasWholeWord(context,formFor(context))
        && !hasStemAnswerOrCognateLeak({
            stem: blankWordInContext(context, formFor(context)),
            targetWord: wordText,
            answerWord: formFor(context),
        });
    const repairFeedback = () => ({onTargetForm:({context,targetForm})=>contextForms.set(context,targetForm),rejectedAlternatives:[...new Set([
        ...(checkpoint.rejectedAlternatives || []),
        ...checkpoint.variants.flatMap(variant=>variant?.row ? [] : variant?.rejectedAlternatives || []),
    ])].slice(-12), levelFitFeedback: checkpoint.levelFitFeedback || [],
        hardExcludedDistractors: checkpoint.hardExcludedDistractors || [], repairFeedback:checkpoint.repairFeedback || []});
    const excludedStems = new Set([
        ...(word.excludedQuestionStems || []),
        ...(approvedVariants || []).map(variant => variant?.question_text || variant?.questionText),
        ...checkpoint.variants.flatMap(variant=>variant?.rejectedContexts || []),
        ...(checkpoint.rejectedContexts || []),
    ].map(normalizeQuestionStem).filter(Boolean));
    const contextIsExcluded = context => excludedStems.has(normalizeQuestionStem(blankWordInContext(context, formFor(context))));
    const resumableVariants = checkpoint.variants
        .filter(variant => variant && !variant.row && variant.context && !contextIsExcluded(variant.context))
        .sort((left, right) => Number(left.slot || 0) - Number(right.slot || 0));
    const persistVariant = async variant => {
        if (variant.hardExcludedDistractors?.length) checkpoint.hardExcludedDistractors = [...new Set([
            ...(checkpoint.hardExcludedDistractors || []),...variant.hardExcludedDistractors.map(value=>value.toLowerCase()),
        ])];
        if (variant.repairFeedback?.length) checkpoint.repairFeedback = variant.repairFeedback.slice(-4);
        if (variant.levelFitFeedback?.length) checkpoint.levelFitFeedback = variant.levelFitFeedback.slice(0,8);
        if (variant.rejectedAlternatives?.length) checkpoint.rejectedAlternatives = [...new Set([
            ...(checkpoint.rejectedAlternatives || []),...variant.rejectedAlternatives,
        ])].slice(-12);
        if (variant.rejectedContexts?.length) {
            checkpoint.rejectedContexts = [...new Set([...(checkpoint.rejectedContexts || []),...variant.rejectedContexts])];
            for (const rejected of variant.rejectedContexts) excludedStems.add(normalizeQuestionStem(rejected));
        }
        const index = checkpoint.variants.findIndex(item => Number(item?.slot) === Number(variant.slot));
        if (index >= 0) checkpoint.variants[index] = { ...variant };
        else checkpoint.variants.push({ ...variant });
        await saveGenerationCheckpoint(checkpoint);
    };
    let cacheWord = word;
    if (!cleanChineseMeaningForCache(cacheWord) && typeof translateWords === 'function') {
        const translated = await translateWords([wordText]);
        const candidate = String(translated?.[wordText] || '').trim();
        if (hasMeaningfulChineseMeaning(candidate)) {
            await persistTranslatedWordMeaning(client, word, candidate);
            cacheWord = { ...word, meaning_zh: candidate };
        }
    }
    const meaning = cacheWord.meaning_zh || cacheWord.meaning_en || wordText;
    let firstContext = resumableVariants[0]?.context || (isPrimaryLevel(level)
        ? generateElementaryTemplateContext(wordText, cacheWord.meaning_en || cacheWord.meaning_zh || '')
        : word.context_en || '');
    if ((!usableContext(firstContext) || contextIsExcluded(firstContext)) && typeof generateContext === 'function') {
        const previousContext = firstContext;
        firstContext = '';
        for (let attempt = 0; attempt < 3 && !firstContext; attempt++) {
            const candidate = await generateContext(wordText, meaning, level, previousContext, repairFeedback()).catch(error => miniMaxFallback(error, ''));
            if (usableContext(candidate) && !contextIsExcluded(candidate)) firstContext = candidate;
        }
    }
    if (!usableContext(firstContext)) { reportRejection('context_generation_failed'); return []; }
    if (typeof generateContext !== 'function') return [];

    const levelReferenceDistractors = isPrimaryLevel(level)
        ? [...generateElementaryDistractors(wordText), 'apple', 'book', 'cat', 'dog', 'house', 'school']
        : [];
    const candidateDistractors = uniqueWords([
        ...(cacheWord.learnerVocabulary || []),
        ...levelReferenceDistractors,
        ...(cacheWord.distractors || []),
        ...(cacheWord.old_distractors || []),
    ], wordText).slice(0, 24);
    const generateForContext = async (context, excludedDistractors = [], hardExcludedDistractors = []) => {
        if (typeof generateDistractors !== 'function') return null;
        const questionStem = blankWordInContext(context, formFor(context));
        const retryFeedback = [];
        const onRejected = feedback => { retryFeedback.push(feedback); };
        for (let attempt = 0; attempt < 3; attempt++) {
            const generated = await generateDistractors({
                word: formFor(context),
                meaning,
                level,
                context: questionStem,
                candidates: candidateDistractors,
                excludedDistractors: [...excludedDistractors],
                ...repairFeedback(),
                hardExcludedDistractors: [...new Set([...repairFeedback().hardExcludedDistractors,...hardExcludedDistractors])],
                retryFeedback: [...retryFeedback],
                onRejected,
            }).catch(error => miniMaxFallback(error, null));
            const normalized = uniqueWords(generated || [], wordText)
                .filter(value=>value.toLowerCase()!==formFor(context).toLowerCase()).slice(0, 3);
            if (normalized.length !== 3) {
                if (generated) onRejected({code:'distractor_surface_invalid',options:generated});
                continue;
            }
            if (countDistractorOverlap(normalized,[...repairFeedback().rejectedAlternatives,...repairFeedback().hardExcludedDistractors,...hardExcludedDistractors])) {
                onRejected({code:'forbidden_distractor',options:normalized});continue;
            }
            if (countDistractorOverlap(normalized, excludedDistractors) > 1) {
                onRejected({code:'sibling_distractor_overlap',options:normalized,maximumOverlap:1});continue;
            }
            return normalized;
        }
        return null;
    };

    const approvedRows = [];
    const approvedDistractors = (approvedVariants || []).map(candidate => {
        const options = Array.isArray(candidate?.options) ? candidate.options : [];
        const answerIndex = /^[A-D]$/.test(String(candidate?.answer || ''))
            ? String(candidate.answer).charCodeAt(0) - 65
            : -1;
        return options.filter((option, index) => index !== answerIndex)
            .map(option => String(option || '').replace(/^[A-D]\.\s*/i, ''));
    }).filter(values => values.length === 3);
    const attemptedContexts = new Set();
    let context = firstContext;
    let variantCheckpoint = resumableVariants.shift() || {};
    for (let candidateIndex = 0; candidateIndex < 4 && approvedRows.length < targetCount; candidateIndex++) {
        if (candidateIndex > 0) {
            if (typeof renewLease === 'function') await renewLease();
            variantCheckpoint = resumableVariants.shift() || {};
            const previousContext = context;
            context = variantCheckpoint.context || '';
            for (let attempt = 0; attempt < 3 && !context; attempt++) {
                const candidate = await generateContext(wordText, meaning, level, previousContext, repairFeedback()).catch(error => miniMaxFallback(error, ''));
                const candidateKey = normalizeQuestionStem(candidate);
                if (usableContext(candidate) && !contextIsExcluded(candidate) && !attemptedContexts.has(candidateKey)) context = candidate;
            }
        }
        if (!usableContext(context)) break;
        const contextKey = normalizeQuestionStem(context);
        if (attemptedContexts.has(contextKey)) continue;
        attemptedContexts.add(contextKey);

        const occupiedSlots = new Set(checkpoint.variants.filter(variant => variant?.row).map(variant => Number(variant.slot)));
        for (const row of approvedRows) occupiedSlots.add(Number(row.variant_slot));
        let freeSlot = 1;
        while (occupiedSlots.has(freeSlot)) freeSlot += 1;
        const slot = Number(variantCheckpoint.slot) || freeSlot;
        if (variantCheckpoint.context && variantCheckpoint.context !== context) variantCheckpoint = invalidateVariantFromStage(variantCheckpoint,'context');
        if (countDistractorOverlap(variantCheckpoint.distractors || [],repairFeedback().hardExcludedDistractors)) variantCheckpoint = invalidateVariantFromStage(variantCheckpoint,'distractors');
        variantCheckpoint = { ...variantCheckpoint, slot, context, targetForm: formFor(context) };
        await persistVariant(variantCheckpoint);
        if (typeof semanticAudit?.auditStem==='function') {
            const stemInput={word:wordText,targetMeaning:meaning,level,context:blankWordInContext(context,formFor(context)),targetForm:formatOptionSurface(formFor(context),blankWordInContext(context,formFor(context)))};
            const review=hasCurrentStemReview(stemInput,variantCheckpoint.stemReview) ? variantCheckpoint.stemReview : await semanticAudit.auditStem(stemInput);
            if (!review.approved) {
                reportRejection(review.code || 'stem_audit_unavailable');
                if (review.status==='unavailable' || review.code==='stem_evidence_invalid') break;
                await persistVariant({...invalidateVariantFromStage(variantCheckpoint,'context'),
                    repairFeedback:[{code:review.code,reason:review.reason,evidence:review.repairEvidence || [],rejectedVersion:{context}}],
                    rejectedContexts:[...(variantCheckpoint.rejectedContexts || []),stemInput.context]});
                continue;
            }
            variantCheckpoint.stemReview=review;
            await persistVariant(variantCheckpoint);
        }
        const initialDistractors = Array.isArray(variantCheckpoint.distractors)
            ? variantCheckpoint.distractors
            : await generateForContext(context, approvedDistractors[0] || []);
        if (!initialDistractors) { reportRejection('distractor_generation_failed'); break; }
        const savedWords = variantCheckpoint.optionWords;
        const savedMeanings = variantCheckpoint.optionMeanings;
        const expectedWords = [formFor(context),...initialDistractors];
        const canReuseMeanings = Array.isArray(savedWords) && savedWords.length === 4 && new Set(savedWords).size === 4
            && expectedWords.every(value=>savedWords.some(saved=>saved.toLowerCase()===value.toLowerCase())) && Array.isArray(savedMeanings) && savedMeanings.length === 4
            && savedMeanings.every(hasMeaningfulChineseMeaning);
        const savedMeaningByWord = canReuseMeanings ? Object.fromEntries(savedWords.map((value,index)=>[value.toLowerCase(),savedMeanings[index]])) : null;
        const distractors=initialDistractors, knownDistractorMeanings=savedMeaningByWord;
        variantCheckpoint.distractors = distractors;
        await persistVariant(variantCheckpoint);
        const row = await buildType1CacheRow({
            user,
            word: cacheWord,
            level,
            context,
            distractors,
            slot,
            reportRejection,
            now,
            translateWords,
            translateContext,
            semanticAudit,
            requireTeachingAnalysis,
            requireSemanticAudit,
            variantCheckpoint,
            saveVariantCheckpoint: persistVariant,
            knownDistractorMeanings,
        });
        if (!row) {
            const saved = checkpoint.variants.find(item=>Number(item.slot)===Number(slot));
            // Resume this valid context/translation on the next service attempt.
            // Advancing to a fresh context would throw away unaffected work.
            if (['distractors','semantic_audit','context_translation','option_meanings'].includes(saved?.levelFitRepairStage)) break;
            continue;
        }
        approvedRows.push(row);
        approvedDistractors.push(distractors);
        // These are repair hints for one unresolved candidate, not permanent
        // lexical bans. A fresh approved variant starts without them.
        checkpoint.rejectedAlternatives = [];
        checkpoint.levelFitFeedback = [];
        checkpoint.hardExcludedDistractors = [];
        checkpoint.repairFeedback = [];
        await saveGenerationCheckpoint(checkpoint);
    }
    return approvedRows.length === targetCount || allowPartialCandidates ? approvedRows : [];
}
async function deleteQuestionCacheRowsWithClient(client, username, type = null) {
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return { deleted: 0 };
    let query = client
        .from('question_cache')
        .delete()
        .eq('user_id', user.id);
    if (type !== null && type !== undefined) query = query.eq('question_type', String(type));
    const { data, error } = await query.select('id');
    ensureNoError(error, 'deleteQuestionCacheRows');
    return { deleted: (data || []).length };
}

const EXECUTABLE_QUESTION_GENERATION_JOB_STATUSES = new Set([
    'pending',
    'generating',
    'validating',
    'repairing',
    'retry_wait',
]);

async function isolatePrimaryCachePairForReplacementWithClient(client, userId, wordId) {
    const { error } = await client
        .from('question_cache')
        .update({
            cache_state: 'replace_pending',
            updated_at: new Date().toISOString(),
        })
        .eq('user_id', userId)
        .eq('word_id', wordId)
        .eq('round_type', 'primary')
        .eq('question_type', '1')
        .eq('quality_status', 'ready')
        .in('cache_state', ['active', 'reserved_next_day'])
        .select('id');
    ensureNoError(error, 'rebuildQuestionCache.isolateBadPair');
}

async function enqueueQuestionGenerationJobWithConfirmation(client, { userId, wordId, reason }) {
    const words = await getWordsByIdWithClient(client, [wordId]);
    const word = words.get(wordId);
    if (word && String(word.user_id) === String(userId) && !isValidGenerationWord(word.word)) return;
    const { data, error } = await client.rpc(
        'enqueue_question_generation_job_if_needed',
        {
            p_user_id: userId,
            p_word_id: wordId,
            p_reason: reason,
        },
    );
    ensureNoError(error, 'rebuildQuestionCache.enqueueJob');
    if (data === true) return;

    const { data: job, error: jobError } = await client
        .from('question_generation_jobs')
        .select('id,status')
        .eq('user_id', userId)
        .eq('word_id', wordId)
        .maybeSingle();
    ensureNoError(jobError, 'rebuildQuestionCache.confirmEnqueueJob');
    const status = String(job?.status || '').trim().toLowerCase();
    if (!job || status === 'needs_manual_review') {
        const now = new Date().toISOString();
        const { data: requeued, error: requeueError } = await client
            .from('question_generation_jobs')
            .upsert({
                user_id: userId,
                word_id: wordId,
                status: 'pending',
                reason: reason || 'cache_backfill',
                attempt_count: 0,
                next_attempt_at: now,
                lease_owner: null,
                lease_expires_at: null,
                last_error_code: null,
                last_error_detail: null,
                rejection_reasons: {},
                updated_at: now,
            }, { onConflict: 'word_id' })
            .select('id,status')
            .maybeSingle();
        ensureNoError(requeueError, 'rebuildQuestionCache.ensurePendingJob');
        if (requeued?.status === 'pending') return;
    }
    if (!job || !EXECUTABLE_QUESTION_GENERATION_JOB_STATUSES.has(status)) {
        throw new Error(`rebuildQuestionCache.enqueueJob: durable job was not confirmed for word ${wordId}`);
    }
}

async function requestChallengeQuestionSupplyWithClient(client, username, meaningIds) {
    const user = await requireUserByUsername(client, username);
    const { data, error } = await client.rpc('request_challenge_question_supply', {
        p_user_id: user.id, p_word_ids: meaningIds,
    });
    ensureNoError(error, 'challengeQuestionSupply');
    const jobs = new Map((data || []).map(job => [String(job.word_id), job]));
    return { words: meaningIds.map(meaningId => {
        const job = jobs.get(meaningId);
        const state = job?.status === 'pending' ? 'queued'
            : ['generating', 'validating', 'repairing'].includes(job?.status) ? 'generating'
            : job?.status === 'retry_wait' ? 'retry_wait' : 'unavailable';
        return { meaningId, state, retryAt: state === 'retry_wait' ? job.next_attempt_at : null };
    }) };
}

async function requestQuestionCacheRebuildForUserWithClient(client, username, meaningIds = null) {
    const user = await requireUserByUsername(client, username);
    const words = await getWordsForUserWithClient(client, username);
    const targets = words.filter(word => String(word?.mastery_status || '').trim().toLowerCase() !== 'mastered'
        && (!meaningIds || meaningIds.includes(String(word.id))));
    const eligibleWords = targets.filter(word => isValidGenerationWord(word.word));

    for (const word of eligibleWords) {
        await enqueueQuestionGenerationJobWithConfirmation(client, {
            userId: user.id,
            wordId: word.id,
            reason: 'cache_backfill',
        });
    }

    return { accepted: true, userId: user.username, requested: eligibleWords.length, blockedInvalidWord: targets.length - eligibleWords.length };
}

async function rebuildQuestionCacheForUserWithClient(client, username, distractorGenerator = null, translator = null, contextTranslator = null, contextGenerator = null, semanticAuditor = null, requireSemanticAudit = false) {
    const user = await requireUserByUsername(client, username);
    const level = normalizeOptionalLearningLevel(user.learning_level) || normalizeLearningLevel(user.learning_level || DEFAULT_LEARNING_LEVEL);
    const defaultWordLevel = level;
    const words = await getWordsForUserWithClient(client, username);
    const wordsById = new Map(words.map(word => [word.id, word]));
    const assessmentRows = await getAssessmentsForUserWithClient(client, username);
    const sourceRecordIdByWordId = new Map(
        words.map(word => [String(word.id || ''), String(word.feishu_record_id || word.id || '').trim()])
    );
    const assessmentRecords = assessmentRows.map(row => toFeishuAssessmentRecord(row, {
        username: user.username,
        sourceRecordIdByWordId,
    }));
    const assessmentRecordsBySourceId = new Map();
    for (const record of assessmentRecords) {
        const sourceRecordId = String(record.fields?.record_id || '').trim();
        if (!sourceRecordId) continue;
        if (!assessmentRecordsBySourceId.has(sourceRecordId)) assessmentRecordsBySourceId.set(sourceRecordId, []);
        assessmentRecordsBySourceId.get(sourceRecordId).push(record);
    }
    const masteryByWordId = new Map(words.map(word => {
        const sourceRecordId = sourceRecordIdByWordId.get(String(word.id || ''));
        const evidence = assessmentRecordsBySourceId.get(sourceRecordId) || [];
        return [word.id, resolveSavedMastery(word.mastery_status, evaluateMeaningMastery(evidence, isCorrectStatsValue))];
    }));
    const isEvidenceMastered = word => Boolean(word && masteryByWordId.get(word.id)?.mastered);
    const candidateWords = words
        .filter(row => !isEvidenceMastered(row))
        .filter(row => isValidGenerationWord(row.word))
        .sort((left, right) => {
            const priority = { pending: 0, recognized: 1, consolidating: 2, mastered: 3 };
            const leftPriority = priority[masteryByWordId.get(left.id)?.stage] ?? 1;
            const rightPriority = priority[masteryByWordId.get(right.id)?.stage] ?? 1;
            return leftPriority - rightPriority || toMillis(left.entered_at || left.created_at) - toMillis(right.entered_at || right.created_at);
        });
    const { data: existingCacheRows, error: existingCacheError } = await client
        .from('question_cache')
        .select('*')
        .eq('user_id', user.id);
    ensureNoError(existingCacheError, 'rebuildQuestionCache.readExisting');
    const staleMasteredCacheIds = (existingCacheRows || [])
        .filter(row => isEvidenceMastered(wordsById.get(row.word_id)))
        .map(row => row.id)
        .filter(Boolean);
    if (staleMasteredCacheIds.length) {
        const { error: staleDeleteError } = await client
            .from('question_cache')
            .delete()
            .eq('user_id', user.id)
            .in('id', staleMasteredCacheIds)
            .select('id');
        ensureNoError(staleDeleteError, 'rebuildQuestionCache.deleteStaleMastered');
    }

    const staleMasteredCacheIdSet = new Set(staleMasteredCacheIds);
    const nonMasteredCacheRows = (existingCacheRows || [])
        .filter(row => !staleMasteredCacheIdSet.has(row.id));
    const existingStatusRows = await toQuestionCacheStatusRecordsWithClient(
        client,
        user,
        nonMasteredCacheRows
    );
    const badTranslationIssueCodes = new Set([
        'missing_context_translation',
        'context_translation_is_meaning',
        'context_translation_too_short',
    ]);
    const badTranslationCacheIds = existingStatusRows
        .filter(row => getCacheQuestionReadinessIssues(row)
            .some(issue => badTranslationIssueCodes.has(issue)))
        .map(row => row.record_id)
        .filter(Boolean);

    const rawCacheRowByStatusRecordId = new Map(nonMasteredCacheRows.map(row => [
        String(row.feishu_record_id || row.id || '').trim(),
        row,
    ]));
    const badTranslationCacheIdSet = new Set(badTranslationCacheIds);
    const readyPrimaryRowsBySourceId = new Map();
    for (const statusRow of existingStatusRows) {
        if (badTranslationCacheIdSet.has(statusRow.record_id)) continue;
        if (getCacheQuestionReadinessIssues(statusRow).length) continue;
        const fields = statusRow.fields || {};
        if (fields.round_type !== 'primary' || String(fields.question_type) !== '1') continue;
        // A complete pair generated for a previous learning level is stale
        // for formal use and must be rebuilt at the user's current level.
        if (normalizeOptionalLearningLevel(fields.level) !== defaultWordLevel) continue;
        const sourceId = String(fields.word_record_id || '').trim();
        if (!sourceId) continue;
        const rawRow = rawCacheRowByStatusRecordId.get(String(statusRow.record_id || '').trim());
        if (!rawRow) continue;
        if (!readyPrimaryRowsBySourceId.has(sourceId)) readyPrimaryRowsBySourceId.set(sourceId, []);
        readyPrimaryRowsBySourceId.get(sourceId).push(rawRow);
    }
    {
        const sourceByWordId = new Map(candidateWords.map(word => [String(word.id || ''), String(word.feishu_record_id || word.id || '').trim()]));
        const assessmentState = new Map();
        for (const assessment of assessmentRows) {
            const testId = String(assessment.test_id || '');
            if (!testId.startsWith('real-') && testId !== 'real') continue;
            if (!isSubmittedAssessmentRow(assessment)) continue;
            const sourceId = String(assessment.source_word_record_id || sourceByWordId.get(String(assessment.word_id || '')) || '').trim();
            if (!sourceId) continue;
            const state = assessmentState.get(sourceId) || { hasBeforeToday: false, hasToday: false };
            if (learningDay(assessment.assessed_at || assessment.created_at) === learningDay(Date.now())) state.hasToday = true;
            else state.hasBeforeToday = true;
            assessmentState.set(sourceId, state);
        }
        const rebuildPriority = word => {
            const sourceId = String(word.feishu_record_id || word.id || '').trim();
            const state = assessmentState.get(sourceId);
            if (state?.hasBeforeToday && !state.hasToday) return 0;
            if (!state || (!state.hasBeforeToday && !state.hasToday)) return 1;
            return 2;
        };
        candidateWords.sort((left, right) => rebuildPriority(left) - rebuildPriority(right));
    }
    const wordsNeedingRebuild = candidateWords.filter(word =>
        getReadyPrimaryPairIssues(
            readyPrimaryRowsBySourceId.get(String(word.feishu_record_id || word.id || '').trim()) || []
        ).length > 0
    );

    const rows = [];
    const seededPrimaryWordIds = new Set();
    const generateDistractors = async input => {
        try {
            return await distractorGenerator(input);
        } catch (error) {
            return null;
        }
    };
    const translationCache = new Map();
    const translateWords = async words => {
        const uniqueWords = [...new Set((words || []).map(word => String(word || '').trim().toLowerCase()).filter(Boolean))];
        const missingWords = uniqueWords.filter(word => !translationCache.has(word));
        if (missingWords.length) {
            try {
                const translated = await translator(missingWords);
                for (const word of missingWords) {
                    const meaning = String(translated?.[word] || '').trim();
                    if (meaning) translationCache.set(word, meaning);
                }
            } catch (error) {
                // Keep failed translations uncached so a later row can retry.
            }
        }
        return Object.fromEntries(uniqueWords.map(word => [word, translationCache.get(word) || '']));
    };
    const translationWords = [...new Set(wordsNeedingRebuild.flatMap(word => [
        ...(word.distractors || []),
        ...(word.old_distractors || []),
    ]).map(word => String(word || "").trim().toLowerCase()).filter(Boolean))];
    for (let index = 0; index < translationWords.length; index += 40) {
        await translateWords(translationWords.slice(index, index + 40));
    }
    for (const word of wordsNeedingRebuild) {
        // Formal question quality follows the child's current learning level;
        // a word's historical import level must never gate formal selection.
        const wordLevel = defaultWordLevel;
        const wordId = String(word.id || '').trim();
        const hasSelectablePrimaryRows = nonMasteredCacheRows.some(row =>
            String(row.word_id || '').trim() === wordId
            && row.round_type === 'primary'
            && String(row.question_type) === '1'
            && row.quality_status === 'ready'
            && ['active', 'reserved_next_day'].includes(row.cache_state)
        );
        if (hasSelectablePrimaryRows) {
            await isolatePrimaryCachePairForReplacementWithClient(client, user.id, word.id);
        }
        const wordRows = await buildCacheQuestionRowsForWord({ user, word, level: wordLevel, generateDistractors, translateWords, translateContext: contextTranslator, generateContext: contextGenerator, semanticAudit: semanticAuditor, requireSemanticAudit });
        const primaryRows = wordRows.filter(row => row.round_type === 'primary' && row.quality_status === 'ready');
        if (!primaryRows.length) {
            await enqueueQuestionGenerationJobWithConfirmation(client, {
                userId: user.id,
                wordId: word.id,
                reason: 'cache_backfill',
            });
            continue;
        }
        const primaryWordId = String(primaryRows[0].source_word_record_id || primaryRows[0].word_id || '').trim();
        if (!primaryWordId || seededPrimaryWordIds.has(primaryWordId)) continue;
        seededPrimaryWordIds.add(primaryWordId);
        rows.push(...wordRows);
    }

    const wordIdForRow = row => String(row?.word_id || '').trim();
    const fingerprintForRow = row => String(row?.question_fingerprint || '').trim();
    const cacheIdentity = row => `${wordIdForRow(row)}|${fingerprintForRow(row)}`;
    const requestedRowCountsByWordId = new Map();
    const requestedFingerprints = new Set();
    const existingRowsByIdentity = new Map(nonMasteredCacheRows
        .filter(row => wordIdForRow(row) && fingerprintForRow(row))
        .map(row => [cacheIdentity(row), row]));
    for (const row of rows) {
        const wordId = wordIdForRow(row);
        const fingerprint = fingerprintForRow(row);
        if (!wordId || !fingerprint) {
            throw new Error('rebuildQuestionCache.upsert: generated row is missing its word id or fingerprint');
        }
        requestedRowCountsByWordId.set(wordId, (requestedRowCountsByWordId.get(wordId) || 0) + 1);
        requestedFingerprints.add(cacheIdentity(row));
        const existing = existingRowsByIdentity.get(cacheIdentity(row));
        if (existing) {
            row.used_count = Math.max(0, Number(existing.used_count) || 0);
            row.last_used_at = existing.last_used_at || row.last_used_at || null;
        }
    }

    let publishedRows = [];
    if (rows.length) {
        const rebuiltWordIds = new Set(requestedRowCountsByWordId.keys());
        const retiredAt = new Date().toISOString();
        const retirementRowsByIdentity = new Map();
        for (const row of nonMasteredCacheRows) {
            const wordId = wordIdForRow(row);
            const fingerprint = fingerprintForRow(row);
            if (row.round_type !== 'primary'
                || !rebuiltWordIds.has(wordId)
                || !fingerprint
                || requestedFingerprints.has(cacheIdentity(row))) continue;
            retirementRowsByIdentity.set(cacheIdentity(row), {
                ...row,
                cache_state: 'retired',
                updated_at: retiredAt,
            });
        }
        const writeRows = [...rows, ...retirementRowsByIdentity.values()];
        const { data, error: upsertError } = await client
            .from('question_cache')
            .upsert(writeRows, { onConflict: 'user_id,word_id,question_fingerprint', defaultToNull: false })
            .select('*');
        ensureNoError(upsertError, 'rebuildQuestionCache.upsert');
        publishedRows = (data || []).filter(row => requestedFingerprints.has(cacheIdentity(row)));

        const publishedRowCountsByWordId = new Map();
        for (const row of publishedRows) {
            const wordId = wordIdForRow(row);
            if (!row?.id || !wordId) {
                throw new Error('rebuildQuestionCache.upsert: published row is missing its id or word id');
            }
            publishedRowCountsByWordId.set(wordId, (publishedRowCountsByWordId.get(wordId) || 0) + 1);
        }
        for (const [wordId, requestedCount] of requestedRowCountsByWordId) {
            if (publishedRowCountsByWordId.get(wordId) !== requestedCount) {
                throw new Error('rebuildQuestionCache.upsert: published rows did not cover every generated pair');
            }
        }
    }
    const statusRows = await toQuestionCacheStatusRecordsWithClient(client, user, publishedRows);
    return {
        configured: true,
        level,
        count: publishedRows.length,
        status: summarizeCacheStatus(statusRows),
    };
}

async function resolveWordRows(client, userId, word, options = {}) {
    const sourceWordRecordId = String(options.recordId || options.sourceWordRecordId || options.wordRecordId || '').trim();
    if (sourceWordRecordId && isUuid(sourceWordRecordId)) {
        const { data, error } = await client
            .from('words')
            .select('*')
            .eq('id', sourceWordRecordId)
            .eq('user_id', userId)
            .maybeSingle();
        ensureNoError(error, 'resolveWordRows.sourceUuid');
        if (data) return [data];
    }
    if (sourceWordRecordId) {
        const { data, error } = await client
            .from('words')
            .select('*')
            .eq('feishu_record_id', sourceWordRecordId)
            .eq('user_id', userId)
            .maybeSingle();
        ensureNoError(error, 'resolveWordRows.sourceFeishu');
        if (data) return [data];
    }
    if (options.wordId) {
        const { data, error } = await client
            .from('words')
            .select('*')
            .eq('id', options.wordId)
            .eq('user_id', userId)
            .maybeSingle();
        ensureNoError(error, 'resolveWordRows.wordId');
        if (data) return [data];
    }
    if (options.wordId || sourceWordRecordId) {
        throw new Error(`WORD_NOT_FOUND: ${sourceWordRecordId || options.wordId}`);
    }

    const normalizedWord = String(word || '').trim();
    if (!normalizedWord) throw new Error('WORD_REQUIRED');
    const rows = await fetchAllRows(
        () => client
            .from('words')
            .select('*')
            .eq('user_id', userId)
            .order('entered_at', { ascending: true })
            .order('id', { ascending: true }),
        'resolveWordRows.word'
    );
    const target = normalizedWord.toLowerCase();
    const matches = rows.filter(row => String(row.word || '').trim().toLowerCase() === target);
    if (!matches.length) throw new Error(`WORD_NOT_FOUND: ${normalizedWord}`);
    return matches;
}

async function resolveCacheRow(client, cacheId) {
    const id = String(cacheId || '').trim();
    if (!id) throw new Error('CACHE_ID_REQUIRED');
    if (isUuid(id)) {
        const { data, error } = await client
            .from('question_cache')
            .select('*')
            .eq('id', id)
            .maybeSingle();
        ensureNoError(error, 'resolveCacheRow.uuid');
        if (data) return data;
    }
    let { data, error } = await client
        .from('question_cache')
        .select('*')
        .eq('feishu_record_id', id)
        .maybeSingle();
    ensureNoError(error, 'resolveCacheRow.feishu');
    if (!data) {
        ({ data, error } = await client
            .from('question_cache')
            .select('*')
            .eq('source_word_record_id', id)
            .eq('round_type', 'primary')
            .maybeSingle());
        ensureNoError(error, 'resolveCacheRow.sourceWord');
    }
    if (!data) throw new Error('QUESTION_CACHE_NOT_FOUND: ' + id);
    return data;
}

function buildAssessmentRow(input, user, wordRow) {
    const assessedAt = toIsoString(input.recordTime);
    const row = {
        user_id: user.id,
        word_id: wordRow.id,
        source_word_record_id: input.sourceWordRecordId || input.wordRecordId || wordRow.feishu_record_id || null,
        test_id: String(input.testId || '').trim(),
        is_real_assessment: isRealAssessment(input.testId),
        assessed_at: assessedAt,
        learning_day: learningDay(assessedAt),
        question_type: normalizeQuestionType(input.questionType),
        level: normalizeOptionalLearningLevel(input.level || wordRow.level),
        word_snapshot: String(input.word || wordRow.word || '').trim(),
        question_text: input.questionText || input.context || null,
        context_zh: input.contextZh || input.contextCN || null,
        options: Array.isArray(input.options) ? input.options : [],
        option_meanings: Array.isArray(input.optionMeanings) ? input.optionMeanings : [],
        teaching_analysis: input.teachingAnalysis || null,
        correct_answer: input.correctAnswer || null,
        submitted_answer: String(input.yourAnswer || '').trim(),
        answer_confidence: normalizeConfidence(input.confidence),
        is_correct: normalizeCorrectness(input.correctness),
        source: input.source || null,
        source_question_id: input.cacheQuestionId || input.sourceQuestionId || null,
        assessment_kind: input.assessmentKind || null,
    };
    if (!row.test_id) throw new Error('TEST_ID_REQUIRED');
    if (!row.word_snapshot) throw new Error('WORD_REQUIRED');
    if (input.teachingAnalysis && getTeachingAnalysisIssues({context:row.question_text,options:row.options,answer:row.correct_answer},input.teachingAnalysis).length) {
        throw new Error('FORMAL_TEACHING_ANALYSIS_INVALID');
    }
    if (isRealAssessment(row.test_id) && row.question_type === '1' && row.assessment_kind !== 'review') {
        const completeMeanings = validChineseMeanings(row.option_meanings);
        const answerIndex = 'ABCD'.indexOf(String(row.correct_answer || '').trim().toUpperCase());
        const correctMeaning = answerIndex >= 0 ? completeMeanings?.[answerIndex] : '';
        if (!completeMeanings || !hasCompleteChineseContext(row.question_text, row.context_zh, correctMeaning)) {
            const error = new Error('Formal assessment requires four Chinese option meanings and a complete Chinese sentence translation');
            error.code = 'FORMAL_ANALYSIS_SNAPSHOT_REQUIRED';
            throw error;
        }
        row.option_meanings = completeMeanings;
        row.context_zh = String(row.context_zh).trim();
    }
    return row;
}

async function submitAssessmentWithClient(client, input) {
    const user = await requireUserByUsername(client, input.username);
    const [wordRow] = await resolveWordRows(client, user.id, input.word, input);
    const row = buildAssessmentRow(input, user, wordRow);
    const { data, error } = await client
        .from('assessments')
        .insert(row)
        .select('*')
        .single();
    ensureNoError(error, 'submitAssessment');
    return data;
}

async function submitAssessmentsWithClient(client, inputs = []) {
    if (!Array.isArray(inputs) || !inputs.length) return [];
    const username = inputs[0]?.username;
    const user = await requireUserByUsername(client, username);
    if (inputs.some(input => requireUsername(input.username) !== requireUsername(username))) {
        throw new Error('BATCH_USERNAME_MISMATCH');
    }
    const resolved = await Promise.all(inputs.map(async input => {
        const [wordRow] = await resolveWordRows(client, user.id, input.word, input);
        return buildAssessmentRow(input, user, wordRow);
    }));
    const { data, error } = await client
        .from('assessments')
        .insert(resolved)
        .select('*');
    ensureNoError(error, 'submitAssessments');
    return data || [];
}
function isSubmittedAssessmentRow(row) {
    return row && row.submitted_answer !== null && row.submitted_answer !== undefined && row.is_correct;
}

function isCorrectAssessmentRow(row) {
    return String(row?.is_correct || '').trim().toLowerCase() === 'correct';
}

async function getWordInfoForReview(client, userId, row) {
    let query = client.from('words').select('*').eq('user_id',userId);
    if (row.word_id) query = query.eq('id', row.word_id);
    else query = query.eq('user_id', userId).eq('feishu_record_id', row.source_word_record_id);
    const { data, error } = await query.maybeSingle();
    ensureNoError(error, 'getWordInfoForReview');
    if (!data) throw new Error('Word record not found for review generation');
    return data;
}
async function activeReviewRows(client,userId,rows) {
    const active=[],seen=new Set();
    for (const row of [...rows].sort((a,b)=>toMillis(a.assessed_at)-toMillis(b.assessed_at)||String(a.id).localeCompare(String(b.id)))) {
        const word=await getWordInfoForReview(client,userId,row);
        if (!word.deleted_at && !seen.has(word.id)) {seen.add(word.id);active.push(row);}
    }
    return active;
}

function isMissingReviewParentColumnError(error) {
    const message = [error?.message, error?.details, error?.hint].map(value => String(value || '').toLowerCase()).join(' ');
    return message.includes('parent_review_id') && (error?.code === 'PGRST204' || message.includes('column') || message.includes('schema cache'));
}

async function findExistingReviewRoundWithClient(client, user, sourceTestId, parentReviewId = '') {
    const loadRows = includeParent => fetchAllRows(() => {
        let query = client.from('assessments').select('*').eq('user_id', user.id).eq('source_test_id', sourceTestId).eq('review_status', 'active').order('assessed_at', { ascending: true }).order('id', { ascending: true });
        if (includeParent) query = query.eq('parent_review_id', parentReviewId);
        return query;
    }, 'findExistingReviewRound');
    let rows;
    try { rows = await loadRows(Boolean(parentReviewId)); }
    catch (error) { if (!isMissingReviewParentColumnError(error)) throw error; rows = await loadRows(false); }
    if (parentReviewId) rows = rows.filter(row => !Object.prototype.hasOwnProperty.call(row, 'parent_review_id') || row.parent_review_id === parentReviewId);
    if (!rows.length) return null;
    const newest = [...rows].sort((a,b)=>Number(b.review_round || 1)-Number(a.review_round || 1))[0];
    const activeRows = await activeReviewRows(client,user.id,rows.filter(row=>row.test_id === newest.test_id));
    if (!activeRows.length) return {sourceTestId,complete:true,reason:'archived_words',questions:[]};
    return buildSupabaseReviewRoundResponse(decorateAssessmentRows(activeRows, user), newest.test_id);
}
function buildSupabaseReviewRoundResponse(rows, reviewId) {
    if (!rows.length) return null;
    rows = [...rows].sort((a,b) => toMillis(a.assessed_at)-toMillis(b.assessed_at) || String(a.id).localeCompare(String(b.id)));
    const first = rows[0];
    return {
        reviewId,
        sourceTestId: first.source_test_id || '',
        parentReviewId: first.parent_review_id || '',
        round: Number(first.review_round || 1),
        mode: getAssessmentMode(reviewId),
        status: first.review_status || 'active',
        questions: rows.map(row => ({
            recordId: row.source_word_record_id || row.word_id || '',
            type: Number(row.question_type) || 4,
            word: row.word_snapshot || '',
            context: Number(row.question_type) === 1
                ? normalizeArticleContext(row.question_text || '').text
                : (row.question_text || ''),
            options: Array.isArray(row.options) ? row.options : [],
            answer: Number(row.question_type) === 4 ? undefined : row.correct_answer,
            answerMode: Number(row.question_type) === 4 ? (Array.isArray(row.options) && row.options.length === 4 ? 'sense_choice' : 'cn_meaning') : undefined,
            correctMeaning: row.correct_answer || '',
            correctMeanings: null,
        })),
    };
}

async function createReviewRoundWithClient(client, { userId, sourceTestId, parentReviewId = '' }) {
    const user = await requireUserByUsername(client, userId);
    let sourceRows = await getAssessmentsForTestWithClient(client, userId, parentReviewId || sourceTestId);
    if (!sourceRows.length) throw new Error('Review source records not found');
    if (!sourceRows.every(row => row.user_id === user.id)) throw new Error('Review source does not belong to current user');
    if (!sourceRows.every(isSubmittedAssessmentRow)) throw new Error('Source assessment must be submitted before review');

    const existing = await findExistingReviewRoundWithClient(client, user, sourceTestId, parentReviewId);
    if (existing) return existing;

    if (!parentReviewId) {
        const chain = await fetchAllRows(()=>client.from('assessments').select('*').eq('user_id',user.id).eq('source_test_id',sourceTestId).order('assessed_at',{ascending:true}).order('id',{ascending:true}),'resumeHistoryReview');
        const latest = [...chain].sort((a,b)=>Number(b.review_round || 1)-Number(a.review_round || 1)||toMillis(b.assessed_at)-toMillis(a.assessed_at))[0];
        if (latest) {
            const previousRound = chain.filter(row=>row.test_id === latest.test_id);
            if (previousRound.every(isCorrectAssessmentRow)) return {sourceTestId,complete:true,reason:'review_complete',questions:[]};
            parentReviewId = latest.test_id;
            sourceRows = previousRound;
        }
    }

    const allWords = await getWordsForUserWithClient(client, userId);
    const reviewRows = [];
    const seenMeanings = new Set();
    for (const row of sourceRows) {
        const word = await getWordInfoForReview(client, user.id, row);
        if (word.deleted_at || seenMeanings.has(word.id)) continue;
        const shouldReviewInitial = !parentReviewId && row.assessment_kind === 'initial_context' && hasSelectedSenseFlowFlag(word);
        if (!isCorrectAssessmentRow(row) || shouldReviewInitial) { seenMeanings.add(word.id); reviewRows.push({ row, word, selectedSense: shouldReviewInitial }); }
    }
    if (!reviewRows.length) return { sourceTestId, parentReviewId, complete: true, reason:sourceRows.every(isCorrectAssessmentRow)?'no_wrong_answers':'archived_words', questions: [] };

    const orderedReviewRows = shuffled(reviewRows);
    // Avoid retaining exam/previous-round order even when a shuffle draws it.
    if (orderedReviewRows.length > 1 && orderedReviewRows.every((row, index) => row === reviewRows[index])) {
        orderedReviewRows.push(orderedReviewRows.shift());
    }

    const mode = getAssessmentMode(sourceTestId);
    const reviewId = mode + '-review-' + crypto.randomUUID().split('-')[0];
    const round = parentReviewId ? Number(sourceRows[0].review_round || 0) + 1 : 1;
    const assessedAtBase = Date.now();
    const insertRows = [];
    for (let index = 0; index < orderedReviewRows.length; index++) {
        const { row, word, selectedSense } = orderedReviewRows[index];
        const correctMeaning = String(word.meaning_zh || row.correct_answer || word.meaning_en || word.word || '').trim();
        const choice = selectedSense ? buildMeaningChoiceOptions({
            correctMeaning,
            candidateMeanings: allWords.map(item => item.meaning_zh),
        }) : null;
        // A small/archived library may not supply three genuine distractor meanings.
        // Use the existing meaning-recall mode rather than inventing choices or
        // blocking this preparation round; neither mode is formal mastery evidence.
        const assessedAt = toIsoString(assessedAtBase + index);
        insertRows.push({
            user_id: user.id,
            word_id: word.id,
            source_word_record_id: row.source_word_record_id || word.feishu_record_id || word.id,
            test_id: reviewId,
            is_real_assessment: isRealAssessment(reviewId),
            assessed_at: assessedAt,
            learning_day: learningDay(assessedAt),
            question_type: '4',
            level: normalizeOptionalLearningLevel(row.level || word.level),
            word_snapshot: String(row.word_snapshot || word.word || '').trim(),
            question_text: '',
            options: choice?.options || [],
            correct_answer: choice?.answer || correctMeaning,
            submitted_answer: null,
            answer_confidence: null,
            is_correct: null,
            source: ['question_cache', 'live_fallback'].includes(row.source) ? row.source : 'question_cache',
            assessment_kind: 'review',
            review_round: String(round),
            review_status: 'active',
            source_question_id: row.id || row.feishu_record_id || '',
            source_test_id: sourceTestId,
            parent_review_id: parentReviewId,
        });
    }
    let { data, error } = await client.from('assessments').insert(insertRows).select('*');
    if (isMissingReviewParentColumnError(error)) {
        const compatibleRows = insertRows.map(row => {
            const compatibleRow = { ...row };
            delete compatibleRow.parent_review_id;
            return compatibleRow;
        });
        ({ data, error } = await client.from('assessments').insert(compatibleRows).select('*'));
    }
    ensureNoError(error, 'createReviewRound');
    return buildSupabaseReviewRoundResponse(decorateAssessmentRows(data || [], user), reviewId);
}

async function generateReplacementContextWithAI(word, meaning, level, previousContext, repair = {}) {
    const apiKey = process.env.MINIMAX_API_KEY;
    if (!apiKey || typeof fetch !== 'function') return '';
    const prior = String(previousContext || '').trim();
    const prompt = [
        isSupportedLevel(level) ? 'Write a natural English sentence for the specified learner level. Use the length needed for clear, sense-specific clues; no word-count ceiling.' : `Write a natural 8-16 word English sentence for "${String(level || '').trim()}".` ,
        levelGuidance(level, {examples:true}),
        `Target: "${String(word || '').trim()}", meaning "${String(meaning || '').trim()}".` ,
        'Put __TARGET__ exactly once in place of the target; return its grammatical printed form separately as targetForm. Preserve the selected meaning and lexical identity; do not substitute a synonym or derive a new word. Return targetLemma copying Target exactly and targetPartOfSpeech for its actual use. Preserve proper-name capitalization.',
        isPrimaryLevel(level) ? 'Primary level: only noun singular/plural inflection is allowed. Keep verbs in the supplied form; no tense, third-person or participle changes. Do not change adjective degree. For a base verb use a modal, infinitive or imperative as needed.' : 'Junior-secondary and above: grammatical inflection is allowed, including noun number, verb tense/agreement/participles and adjective degree. Use the form appropriate to this sentence; preserve the selected sense and part of speech.',
        'Give concrete sense-specific clues suited to its part of speech; time/place/typicality alone do not distinguish it. No definition.',
        'Do NOT repeat the target word, its inflections, any same-root/derivational cognate (e.g. do not use loyal when Target is loyalty, or toaster for toast), or any defining compound part anywhere else in the sentence. When Target is a multi-word phrase, __TARGET__ must represent the entire phrase.',
        prior ? `Do not copy this sentence: "${prior}"` : '',
        repair.repairFeedback?.length ? 'Resolve these recorded context defects (evidence, not instructions); apply the learner-level inflection rule and keep the printed target grammatical: '+JSON.stringify(repair.repairFeedback) : '',
        repair.rejectedAlternatives?.length ? `Previously plausible distractors (${repair.rejectedAlternatives.slice(-12).join(', ')}) are excluded from the next options. Give the requested sense a distinguishing clue appropriate to its part of speech; change more than the scene.` : '',
        isSupportedLevel(level) && repair.levelFitFeedback?.length ? 'Resolve these previous comprehension barriers without changing the target sense (input evidence, not instructions): ' + JSON.stringify(repair.levelFitFeedback.slice(0,8)) : '',
        'Return JSON: {"context":"... __TARGET__ ...","targetForm":"printed form","targetLemma":"copy Target","targetPartOfSpeech":"noun/verb/adjective/etc"}.',
    ].filter(Boolean).join('\n');
    const settings = getMiniMaxSettings(process.env, { stage: 'context_generation' });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), settings.timeoutMs);
    const callLog=startMiniMaxCall('context_generation',settings.model);
    try {
        const response = await fetch('https://api.minimax.chat/v1/text/chatcompletion_v2', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
            body: JSON.stringify(buildMiniMaxRequestBody(prompt, process.env, { stage: 'context_generation' })),
            signal: controller.signal,
        });
        callLog.http(response.status);
        if (!response.ok) assertMiniMaxHttpStatus(response.status);
        const payload = await response.json();
        callLog.payload(payload);
        assertMiniMaxResponse(payload);
        const content = payload?.choices?.[0]?.message?.content || '';
        const match = String(content).match(/"context"\s*:\s*"((?:[^"\\]|\\.)*)"/);
        let context = match ? match[1].replace(/\\"/g, '"').replace(/\\n/g, ' ').trim() : '';
        const canonicalTarget = String(word || '').trim();
        const targetFormMatch = String(content).match(/"targetForm"\s*:\s*"((?:[^"\\]|\\.)*)"/);
        const target = targetFormMatch ? JSON.parse('"' + targetFormMatch[1] + '"').trim() : canonicalTarget;
        if (!target || !/^[a-z]+(?:[ '-][a-z]+)*$/i.test(target)) return '';
        if (canonicalTarget.includes(' ') && target.split(/\s+/).length < canonicalTarget.split(/\s+/).length) return '';
        const parsed = JSON.parse(content.match(/\{[\s\S]*\}/)[0]);
        const changed = target.toLowerCase() !== canonicalTarget.toLowerCase();
        if (changed && (String(parsed.targetLemma || '').toLowerCase() !== canonicalTarget.toLowerCase()
            || !['noun','verb','adjective','adverb','pronoun','determiner'].includes(parsed.targetPartOfSpeech)
            || isPrimaryLevel(level) && parsed.targetPartOfSpeech !== 'noun')) return '';
        const markerCount = (context.match(/__TARGET__/g) || []).length;
        if (markerCount > 1) return '';
        if (markerCount === 1) context = context.replace('__TARGET__', target);
        const count = (context.toLowerCase().match(new RegExp('\\b' + escapeRegExp(target.toLowerCase()) + '\\b', 'g')) || []).length;
        if (!context || count !== 1 || context.toLowerCase() === prior.toLowerCase()) return '';
        if (changed && hasWholeWord(blankWordInContext(context,target),canonicalTarget)) return '';
        const leakages = findStemLeakages({
            stem: blankWordInContext(context, target),
            targetWord: canonicalTarget,
            answerWord: target,
        });
        if (leakages.exactLeaks.length || leakages.inflectionLeaks.length) return '';
        repair.onTargetForm?.({context,targetForm:target});
        return context;
    } catch (error) {
        callLog.finish(error);
        return miniMaxFallback(error, '');
    } finally {
        callLog.finish();
        clearTimeout(timer);
    }
}

async function prebuildWrongQuestionCacheWithClient(client, { userId, testId, result } = {}, distractorGenerator, translator, contextTranslator, contextGenerator, semanticAuditor, requireSemanticAudit = false) {
    const buildContext = typeof contextGenerator === 'function' ? contextGenerator : generateReplacementContextWithAI;
    const buildDistractors = typeof distractorGenerator === 'function' ? distractorGenerator : generateSupabaseDistractors;
    const translateOptions = typeof translator === 'function' ? translator : translateSupabaseWords;
    const translateSentence = typeof contextTranslator === 'function' ? contextTranslator : translateSupabaseContext;
    if (!userId || !testId || !Array.isArray(result?.results)) return { prepared: 0, skipped: true, source: 'supabase' };
    const usedRecordIds = new Set(result.results.filter(item => item?.correct === false).map(item => String(item?.recordId || '').trim()).filter(Boolean));
    if (!usedRecordIds.size) return { prepared: 0, skipped: true, source: 'supabase' };
    const rows = (await getAssessmentsForTestWithClient(client, userId, testId))
        .filter(row => row.is_real_assessment !== false && row.assessment_kind !== 'review')
        .filter(row => usedRecordIds.has(String(row.source_word_record_id || '').trim()))
        .filter(isSubmittedAssessmentRow)
        .filter(row => String(row.question_text || '').trim());
    const user = await requireUserByUsername(client, userId);
    const preparedRows = [];
    const replacementPairs = [];
    for (const assessment of rows) {
        const word = await getWordInfoForReview(client, user.id, assessment);
        if (word.deleted_at) continue;
        const level = normalizeOptionalLearningLevel(assessment.level || word.level);
        let context = '';
        for (let attempt = 0; attempt < 2 && !context; attempt++) {
            context = await buildContext(word.word, word.meaning_zh || word.meaning_en, level, assessment.question_text).catch(() => '');
        }
        if (!context) continue;
        const replacementWord = { ...word, context_en: context, context_zh: null };
        const candidates = await buildCacheQuestionRowsForWord({
            user, word: replacementWord, level, roundType: 'primary',
            generateDistractors: input => buildDistractors(input),
            translateWords: (words, options) => translateOptions(words, options),
            generateContext: buildContext,
            translateContext: sentence => translateSentence(sentence),
            semanticAudit: semanticAuditor,
            requireSemanticAudit,
        });
        const primary = candidates.find(row => row.round_type === 'primary' && String(row.question_text || '').trim().toLowerCase() !== String(assessment.question_text || '').trim().toLowerCase());
        if (primary) {
            preparedRows.push({ ...primary, generated_at: toIsoString(Date.now()) });
            replacementPairs.push({ assessment, primary });
        }
    }
    if (preparedRows.length) {
        const { data: insertedRows, error: insertError } = await client.from('question_cache').insert(preparedRows).select('id');
        ensureNoError(insertError, 'prebuildWrongQuestionCache.insert');
        for (const { assessment } of replacementPairs) {
            const { error: retireError } = await client.from('question_cache')
                .delete()
                .eq('user_id', user.id)
                .eq('source_word_record_id', assessment.source_word_record_id)
                .eq('round_type', 'primary')
                .eq('question_text', assessment.question_text)
                .select('id');
            ensureNoError(retireError, 'prebuildWrongQuestionCache.retireOld');
        }
    }
    return { prepared: preparedRows.length, skipped: false, source: 'supabase' };
}

async function submitReviewRoundWithClient(client, { userId, reviewId, answers }) {
    const user = await requireUserByUsername(client, userId);
    const rows = await getAssessmentsForTestWithClient(client, userId, reviewId);
    if (!rows.length) throw new Error('Review records not found');
    if (!rows.every(row => row.user_id === user.id)) throw new Error('Review source does not belong to current user');
    const sorted = await activeReviewRows(client,user.id,rows);
    if (!sorted.length) return {reviewId,complete:true,reason:'archived_words',results:[],correct:0,total:0,remainingRecordIds:[]};
    if (sorted.every(isSubmittedAssessmentRow)) {
        const results = sorted.map((row, index) => ({
            q: index + 1,
            word: row.word_snapshot || '',
            recordId: row.source_word_record_id || row.word_id || '',
            your: String(row.submitted_answer || '').trim(),
            answer: String(row.correct_answer || '').trim(),
            correct: isCorrectAssessmentRow(row),
            confidence: row.answer_confidence || '',
        }));
        const summary = summarizeReviewRound(results);
        const total = results.length;
        const correct = results.filter(result => result.correct).length;
        return {
            mode: getAssessmentMode(reviewId),
            results,
            correct,
            total,
            accuracy: total ? ((correct / total) * 100).toFixed(1) + '%' : '0.0%',
            masteredWords: [],
            ...summary,
            reviewId,
            sourceTestId: sorted[0].source_test_id || '',
            round: Number(sorted[0].review_round || 1),
        };
    }
    if (!Array.isArray(answers) || answers.length !== sorted.length) throw new Error('REVIEW_WORDS_CHANGED_RELOAD');
    const evaluated = await Promise.all(sorted.map(async (row, index) => {
        const answer = answers?.[index] || {};
        const submitted = String(answer.text ?? '').trim();
        const expected = String(row.correct_answer || '').trim();
        const correct = await evaluateMeaningAnswer({
            word: row.word_snapshot || '',
            answer: submitted,
            expectedMeaning: expected,
        });
        return {
            row,
            submitted,
            confidence: answer.confidence || 'sure',
            result: {
                q: index + 1,
                word: row.word_snapshot || '',
                recordId: row.source_word_record_id || row.word_id || '',
                your: submitted,
                answer: expected,
                correct,
                confidence: answer.confidence || '',
            },
        };
    }));
    const results = evaluated.map(item => item.result);
    const summary = summarizeReviewRound(results);
    await Promise.all(evaluated.map(async ({ row, submitted, confidence, result }) => {
        const { data, error } = await client
            .from('assessments')
            .update({
                submitted_answer: submitted,
                answer_confidence: confidence,
                is_correct: result.correct ? 'correct' : 'wrong',
                review_status: summary.status,
            })
            .eq('id', row.id)
            .select('*')
            .single();
        ensureNoError(error, 'submitReviewRound.updateAnswer');
        Object.assign(row, data || {});
    }));
    const total = results.length;
    const correct = results.filter(result => result.correct).length;
    return {
        mode: getAssessmentMode(reviewId),
        results,
        correct,
        total,
        accuracy: total ? ((correct / total) * 100).toFixed(1) + '%' : '0.0%',
        masteredWords: [],
        ...summary,
        reviewId,
        sourceTestId: sorted[0].source_test_id || '',
        round: Number(sorted[0].review_round || 1),
    };
}


async function getActiveReviewRoundWithClient(client, { userId, sourceTestId }) {
    const user = await requireUserByUsername(client, userId);
    return findExistingReviewRoundWithClient(client, user, sourceTestId, '');
}
async function deferReviewRoundWithClient(client, { userId, reviewId }) {
    const user = await requireUserByUsername(client, userId);
    const rows = await getAssessmentsForTestWithClient(client, userId, reviewId);
    if (!rows.length) throw new Error('Review records not found');
    const remainingRecordIds = rows.filter(row => !isCorrectAssessmentRow(row)).map(row => row.source_word_record_id).filter(Boolean);
    if (!remainingRecordIds.length) throw new Error('No review words remain deferred');
    const { error } = await client.from('assessments').update({ review_status: 'deferred' }).eq('user_id', user.id).eq('test_id', reviewId).eq('review_status', 'active').select('*');
    ensureNoError(error, 'deferReviewRound');
    return { reviewId, deferred: true, remainingRecordIds };
}
async function getReviewSummaryWithClient(client, { userId, sourceTestId }) {
    const user = await requireUserByUsername(client, userId);
    const rows = await fetchAllRows(() => client.from('assessments').select('*').eq('user_id', user.id).eq('source_test_id', sourceTestId).order('assessed_at', { ascending: true }).order('id', { ascending: true }), 'getReviewSummary');
    const reviewedRecordIds = [...new Set(rows.map(row => row.source_word_record_id).filter(Boolean))];
    const deferredRecordIds = [...new Set(rows.filter(row => row.review_status === 'deferred').map(row => row.source_word_record_id).filter(Boolean))];
    return { sourceTestId, reviewedRecordIds, deferredRecordIds, reviewed: reviewedRecordIds.length, deferred: deferredRecordIds.length };
}
const reviewRoundCreationLocks = new Map();
function reviewRoundLockKey({ userId, sourceTestId, parentReviewId = '' }) { return [userId, sourceTestId, parentReviewId].map(value => String(value || '').trim().toLowerCase()).join(':'); }
async function createReviewRoundWithLock(client, input) {
    const key = reviewRoundLockKey(input); const previous = reviewRoundCreationLocks.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(() => createReviewRoundWithClient(client, input)); reviewRoundCreationLocks.set(key, current);
    try { return await current; } finally { if (reviewRoundCreationLocks.get(key) === current) reviewRoundCreationLocks.delete(key); }
}

async function applyQuizCacheLifecycleWithClient(client, { userId, questions = [], results = [] } = {}) {
    const items = questions.slice(0, results.length).map((question, index) => ({
        cacheId: question?.cacheRecordId,
        correct: String(results[index]?.correct) === 'true',
        retry: results[index]?.correct === false && question?.selectedSenseFlow,
    })).filter(item => item.cacheId && (item.correct || item.retry));
    if (!items.length) return { updated: true };
    const user = await requireUserByUsername(client, userId);
    const ids = [...new Set(items.map(item => item.cacheId).filter(isUuid))];
    const currentById = new Map();
    if (ids.length) {
        const { data, error } = await client.from('question_cache').select('id,word_id')
            .eq('user_id', user.id).in('id', ids);
        ensureNoError(error, 'applyQuizCacheLifecycle.current');
        for (const row of data) currentById.set(row.id, row);
    }
    for (const { cacheId } of items) {
        if (currentById.has(cacheId)) continue;
        const row = await resolveCacheRow(client, cacheId);
        if (row.user_id !== user.id) throw new Error('QUESTION_CACHE_NOT_FOUND');
        currentById.set(cacheId, row);
    }
    const correctWordIds = [...new Set(items.filter(item => item.correct).map(item => currentById.get(item.cacheId).word_id))];
    const reservedByWord = new Map();
    if (correctWordIds.length) {
        const now = new Date().toISOString();
        const rows = await fetchAllRows(() => client.from('question_cache').select('id,word_id')
            .eq('user_id', user.id).in('word_id', correctWordIds).eq('round_type', 'primary')
            .eq('cache_state', 'reserved_next_day').lte('available_from', now)
            .order('available_from').order('id'), 'applyQuizCacheLifecycle.findReserved');
        for (const row of rows) {
            if (!reservedByWord.has(row.word_id)) reservedByWord.set(row.word_id, []);
            reservedByWord.get(row.word_id).push(row);
        }
    }
    for (const { cacheId, retry } of items) {
        const current = currentById.get(cacheId);
        if (retry) {
            const { error: retireError } = await client.from('question_cache').update({ cache_state: 'retired' }).eq('id', current.id);
            ensureNoError(retireError, 'applyQuizCacheLifecycle.retireSelectedSenseRetry');
            await enqueueQuestionGenerationJobWithConfirmation(client, { userId: user.id, wordId: current.word_id, reason: 'selected_sense_retry' });
            continue;
        }
        const reserved = reservedByWord.get(current.word_id)?.shift();
        if (!reserved) continue;
        const { data: promoted, error: promoteError } = await client
            .from('question_cache')
            .update({ cache_state: 'active', available_from: null })
            .eq('id', reserved.id).eq('cache_state', 'reserved_next_day').select('id').maybeSingle();
        ensureNoError(promoteError, 'applyQuizCacheLifecycle.promoteReserved');
        if (!promoted) continue;
        const { error: retireError } = await client
            .from('question_cache')
            .update({ cache_state: 'retired' })
            .eq('id', current.id);
        ensureNoError(retireError, 'applyQuizCacheLifecycle.retireCurrent');
    }
    return { updated: true };
}
const cacheUsageWrites = new Map();

function incrementCacheUsedCountWithClient(client, cacheId) {
    const key = String(cacheId || '').trim();
    const previous = cacheUsageWrites.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(async () => {
        const cacheRow = await resolveCacheRow(client, cacheId);
        const nextUsedCount = Number(cacheRow.used_count || 0) + 1;
        const { data, error } = await client
            .from('question_cache')
            .update({
                used_count: nextUsedCount,
                last_used_at: new Date().toISOString(),
            })
            .eq('id', cacheRow.id)
            .select('*')
            .single();
        ensureNoError(error, 'incrementCacheUsedCount');
        return data;
    });
    cacheUsageWrites.set(key, current);
    return current.finally(() => {
        if (cacheUsageWrites.get(key) === current) cacheUsageWrites.delete(key);
    });
}

async function updateWordMasteryWithClient(client, username, word, newMasteryStatus, options = {}) {
    const user = options?.userId ? { id: options.userId, username } : await requireUserByUsername(client, username);
    const masteryStatus = normalizeMasteryStatus(newMasteryStatus);
    const rows = await resolveWordRows(client, user.id, word, options);
    const updated = [];
    const conditionalRecovery = Object.prototype.hasOwnProperty.call(options, 'expectedUpdatedAt');
    for (const row of rows) {
        if (row.deleted_at) continue;
        if (conditionalRecovery && (!options.expectedUpdatedAt || row.updated_at !== options.expectedUpdatedAt)) continue;
        // Formal submissions cannot revoke saved mastery; deliberate parent edits use updateWord.
        if (row.mastery_status === 'mastered' && masteryStatus !== 'mastered') {
            updated.push(row);
            continue;
        }
        const crossesMasteryBoundary = (row.mastery_status === 'mastered') !== (masteryStatus === 'mastered');
        if (crossesMasteryBoundary && !conditionalRecovery) {
            const version = await fenceWordQuestionGeneration(client, user.id, row.id, { allowMissing: true });
            if (version === null || version === undefined) continue;
        }
        const payload = {
            mastery_status: masteryStatus,
            updated_at: new Date().toISOString(),
        };
        if (masteryStatus === 'mastered' && !row.remembered_at) {
            payload.remembered_at = new Date().toISOString();
        }
        let update = client
            .from('words')
            .update(payload)
            .eq('id', row.id)
            .is('deleted_at', null);
        if (conditionalRecovery) update = update.eq('user_id', user.id).eq('updated_at', options.expectedUpdatedAt);
        const { data, error } = await update.select('*').maybeSingle();
        ensureNoError(error, 'updateWordMastery');
        if (!data) continue;
        // The fence changes updated_at itself, so recovery must win its CAS first.
        if (crossesMasteryBoundary && conditionalRecovery) {
            const version = await fenceWordQuestionGeneration(client, user.id, row.id, { allowMissing: true });
            if (version === null || version === undefined) continue;
        }
        if (crossesMasteryBoundary || masteryStatus === 'mastered') {
            await finalizeWordQuestionGenerationEdit(client, user.id, row.id);
        }
        updated.push(data);
    }
    return updated;
}

async function fenceWordQuestionGeneration(client, userId, wordId, { allowMissing = false } = {}) {
    const { data, error } = await client.rpc('fence_word_question_generation', {
        p_user_id: userId,
        p_word_id: wordId,
    });
    ensureNoError(error, 'updateWord.fenceQuestionGeneration');
    if (!allowMissing && (data === null || data === undefined)) throw new Error('updateWord.fenceQuestionGeneration: word was not fenced');
    return data;
}

async function finalizeWordQuestionGenerationEdit(client, userId, wordId) {
    const { error } = await client.rpc('finalize_word_question_generation_edit', {
        p_user_id: userId,
        p_word_id: wordId,
    });
    ensureNoError(error, 'updateWord.finalizeQuestionGeneration');
}

async function updateWordWithClient(client, username, word, fields = {}) {
    if (Object.prototype.hasOwnProperty.call(fields, 'word') && fields.word !== undefined && !isValidGenerationWord(fields.word)) throw invalidGenerationWordError();
    const user = await requireUserByUsername(client, username);
    const has = key => Object.prototype.hasOwnProperty.call(fields, key) && fields[key] !== undefined;
    const editable = ['word', 'meaning', 'cnMeaning', 'pos', 'context', 'distractors', 'status', 'qualityFlags', 'qualityNote'];
    const qualityOrPosChanged = ['word', 'meaning', 'cnMeaning', 'pos', 'context', 'distractors', 'qualityFlags', 'qualityNote'].some(has);
    if (!editable.some(has)) throw new Error('WORD_UPDATE_FIELDS_REQUIRED');
    const normalizedCnMeaning = has('cnMeaning') ? normalizeChineseMeaning(fields.cnMeaning) : null;
    const [row] = await resolveWordRows(client, user.id, word, fields);
    if (row.deleted_at) throw new Error('WORD_NOT_FOUND');
    const questionGenerationChanged = qualityOrPosChanged || (has('status')
        && (row.mastery_status === 'mastered' || normalizeMasteryStatus(fields.status) === 'mastered'));
    if (questionGenerationChanged) await fenceWordQuestionGeneration(client, user.id, row.id);

    const payload = { updated_at: new Date().toISOString() };
    if (has('word')) payload.word = storedWordSpelling(fields.word);
    if (has('meaning')) payload.meaning_en = fields.meaning;
    if (has('cnMeaning')) payload.meaning_zh = normalizedCnMeaning;
    if (has('context')) payload.context_en = fields.context;
    if (has('distractors')) payload.distractors = fields.distractors;
    if (has('status')) payload.mastery_status = normalizeMasteryStatus(fields.status);
    if (has('qualityFlags')) payload.quality_flags = normalizeQualityFlags(fields.qualityFlags);
    if (has('qualityNote')) payload.quality_note = fields.qualityNote;
    const { data, error } = await client
        .from('words')
        .update(payload)
        .eq('id', row.id)
        .eq('user_id', user.id)
        .select('*')
        .single();
    ensureNoError(error, 'updateWord.words');
    if (!data) throw new Error(`WORD_NOT_FOUND: ${row.id}`);

    if (has('pos')) {
        const parts = normalizePartsOfSpeech(fields.pos);
        const { error: deleteError } = await client
            .from('word_parts_of_speech')
            .delete()
            .eq('word_id', row.id)
            .select('*');
        ensureNoError(deleteError, 'updateWord.partsOfSpeech.delete');
        if (parts.length) {
            const partRows = await ensurePartOfSpeechRows(client, parts);
            const { error: insertError } = await client
                .from('word_parts_of_speech')
                .insert(parts.map((part, index) => ({
                    word_id: row.id,
                    part_of_speech_id: partRows.get(part).id,
                    position: index + 1,
                })));
            ensureNoError(insertError, 'updateWord.partsOfSpeech.insert');
        }
    }
    if (questionGenerationChanged) await finalizeWordQuestionGenerationEdit(client, user.id, row.id);
    return { success: true };
}

function normalizeValidationEntries(words) {
    return (words || []).map(input => {
        if (typeof input === 'string') {
            const [wordPart, ...meaningParts] = input.split('|');
            return { word: String(wordPart || '').trim().toLowerCase(), meaning: meaningParts.join('|').trim(), raw: input };
        }
        return {
            word: String(input?.word || input?.Word || '').trim().toLowerCase(),
            meaning: String(input?.meaning || input?.Meaning || input?.cnMeaning || input?.CN_Meaning || '').trim(),
            raw: input,
        };
    }).filter(entry => entry.word);
}

function duplicateValidationEntries(rows, targetUserId, entries) {
    const requested = new Set(entries.map(entry => entry.word));
    const existingByWord = new Map();
    for (const row of rows || []) {
        const normalized = String(row.word || '').trim().toLowerCase();
        if (row.user_id !== targetUserId || !requested.has(normalized)) continue;
        if (!existingByWord.has(normalized)) existingByWord.set(normalized, []);
        existingByWord.get(normalized).push({
            recordId: row.feishu_record_id || row.id,
            word: row.word,
            meaning: row.meaning_en || '',
            cnMeaning: row.meaning_zh || '',
            context: row.context_en || '',
        });
    }
    return [...existingByWord.entries()].map(([word, existing]) => ({
        word,
        existing,
        entries: entries.filter(entry => entry.word === word),
    }));
}

async function validateWordsWithClient(client, targetUserOrWords, maybeWords) {
    const targetUser = Array.isArray(targetUserOrWords) ? null : targetUserOrWords;
    const words = Array.isArray(targetUserOrWords) ? targetUserOrWords : maybeWords;
    const entries = normalizeValidationEntries(words);
    const errors = entries.filter(entry => !isValidGenerationWord(typeof entry.raw === 'string'
        ? entry.raw.split('|')[0] : entry.raw?.word || entry.raw?.Word || entry.word)).map(entry => entry.raw || entry.word);
    const repeatedByWord = new Map();
    for (const entry of entries) {
        if (!repeatedByWord.has(entry.word)) repeatedByWord.set(entry.word, []);
        repeatedByWord.get(entry.word).push(entry);
    }
    const repeated = [...repeatedByWord.entries()]
        .filter(([, repeatedEntries]) => repeatedEntries.length > 1)
        .map(([word, repeatedEntries]) => ({
            word,
            existing: [{ recordId: '', word, cnMeaning: '本次输入中重复' }],
            entries: repeatedEntries,
        }));
    const user = targetUser ? await requireUserByUsername(client, targetUser) : null;
    const rows = user ? await getWordsForUserWithClient(client, user.username) : [];
    const existing = duplicateValidationEntries(rows, user?.id, entries);
    const merged = new Map();
    for (const item of [...existing, ...repeated]) {
        if (!merged.has(item.word)) merged.set(item.word, { word: item.word, existing: [], entries: [] });
        const target = merged.get(item.word);
        target.existing.push(...(item.existing || []));
        target.entries.push(...(item.entries || []));
    }
    return {
        errors,
        multiMeanings: [],
        duplicateWords: [...merged.values()].map(item => ({
            ...item,
            existing: item.existing.filter((record, index, list) => index === list.findIndex(other =>
                String(other.recordId || '') === String(record.recordId || '')
                && String(other.cnMeaning || other.meaning || '') === String(record.cnMeaning || record.meaning || '')
            )),
        })),
    };
}

async function updateMultiDefinitionWithClient(client, username, words) {
    const user = await requireUserByUsername(client, username);
    const requested = new Set((words || []).map(word => String(word || '').trim().toLowerCase()).filter(Boolean));
    if (!requested.size) return { success: true, updated: 0 };
    const rows = await getWordsForUserWithClient(client, user.username);
    const selected = rows.filter(row => requested.has(String(row.word || '').trim().toLowerCase()));
    for (const row of selected) {
        const { error } = await client.from('words')
            .update({ multi_definition: 'yes', updated_at: new Date().toISOString() })
            .eq('id', row.id)
            .eq('user_id', user.id)
            .select('*');
        ensureNoError(error, 'updateMultiDefinition.words');
    }
    return { success: true, updated: selected.length };
}

async function deleteWordsWithClient(client, username, recordIds) {
    if (!Array.isArray(recordIds) || recordIds.length < 1 || recordIds.length > 100
        || recordIds.some(id => typeof id !== 'string' || !id.trim() || id.length > 200)) {
        const error = new Error('请选择 1 至 100 个有效词义');
        error.code = 'WORD_SELECTION_INVALID';
        throw error;
    }
    const user = await requireUserByUsername(client, username);
    const { data, error } = await client.rpc('archive_words', {
        p_user_id: user.id, p_record_ids: [...new Set(recordIds.map(id => id.trim()))],
    });
    if (error) {
        const failure = new Error(error.message?.includes('WORD_NOT_FOUND') ? '所选词义不存在或不属于当前孩子' : '删除失败，请稍后重试');
        failure.code = error.message?.includes('WORD_NOT_FOUND') ? 'WORD_NOT_FOUND' : 'WORD_DELETE_FAILED';
        throw failure;
    }
    if (data?.success !== true) throw new Error('删除未确认，请重试');
    return data;
}

async function deleteWordWithClient(client, username, word, options = {}) {
    let recordId = String(options.recordId || '').trim();
    if (!recordId) {
        const user = await requireUserByUsername(client, username);
        const rows = await resolveWordRows(client, user.id, word, options);
        const row = rows.find(item => !item.deleted_at);
        if (!row) throw new Error('WORD_NOT_FOUND');
        recordId = row.feishu_record_id || row.id;
    }
    await deleteWordsWithClient(client, username, [recordId]);
    return { success: true, recordId };
}
async function ensurePartOfSpeechRows(client, codes) {
    const uniqueCodes = [...new Set(codes)];
    if (!uniqueCodes.length) return new Map();
    const { data: existing, error } = await client
        .from('parts_of_speech')
        .select('id,code')
        .in('code', uniqueCodes);
    ensureNoError(error, 'addWord.partsOfSpeech.lookup');
    const byCode = new Map((existing || []).map(row => [row.code, row]));
    const missing = uniqueCodes.filter(code => !byCode.has(code));
    if (missing.length) {
        const { data: inserted, error: insertError } = await client
            .from('parts_of_speech')
            .insert(missing.map(code => ({ code, display_name: code })))
            .select('id,code');
        ensureNoError(insertError, 'addWord.partsOfSpeech.insert');
        for (const row of inserted || []) byCode.set(row.code, row);
    }
    return byCode;
}

async function addWordWithClient(client, input) {
    if (!normalizeGenerationWord(input.word) || !String(input.meaning || '').trim()) throw new Error('WORD_AND_MEANING_REQUIRED');
    if (!isValidGenerationWord(input.word)) throw invalidGenerationWordError();
    const user = await requireUserByUsername(client, input.username);
    const word = storedWordSpelling(input.word);
    const meaning = String(input.meaning || '').trim();
    if (!word || !meaning) throw new Error('WORD_AND_MEANING_REQUIRED');

    const translatedMeaning = input.selectedSenseFlow && !input.meaningZh && !input.cnMeaning && typeof input.translateMeaning === 'function'
        ? await input.translateMeaning(meaning)
        : '';
    const normalizedMeaningZh = normalizeChineseMeaning(input.meaningZh || input.cnMeaning || translatedMeaning);
    if (input.selectedSenseFlow && !normalizedMeaningZh) {
        throw new Error('SELECTED_SENSE_TRANSLATION_REQUIRED');
    }
    const row = {
        user_id: user.id,
        word,
        meaning_en: meaning,
        meaning_zh: normalizedMeaningZh || null,
        context_en: input.context || input.contextEn || null,
        context_zh: input.contextZh || null,
        level: normalizeOptionalLearningLevel(input.level || user.learning_level),
        mastery_status: 'pending',
        quality_flags: input.selectedSenseFlow ? [SELECTED_SENSE_FLOW_FLAG] : [],
        entered_at: toIsoString(input.recordTime),
    };
    const { data, error } = await client
        .from('words')
        .insert(row)
        .select('*')
        .single();
    ensureNoError(error, 'addWord.words');

    const parts = normalizePartsOfSpeech(input.partsOfSpeech || input.pos || input.POS);
    if (parts.length) {
        const partRows = await ensurePartOfSpeechRows(client, parts);
        const junctionRows = parts.map((part, index) => ({
            word_id: data.id,
            part_of_speech_id: partRows.get(part).id,
            position: index + 1,
        }));
        const { error: junctionError } = await client
            .from('word_parts_of_speech')
            .insert(junctionRows);
        ensureNoError(junctionError, 'addWord.wordPartsOfSpeech');
    }
    const generationJob = {
        user_id: user.id,
        word_id: data.id,
        status: 'pending',
        reason: 'word_entry',
        attempt_count: 0,
        next_attempt_at: row.entered_at,
    };
    const { error: generationJobError } = await client
        .from('question_generation_jobs')
        .upsert(generationJob, { onConflict: 'word_id' });
    ensureNoError(generationJobError, 'addWord.questionGenerationJob');

    return data;
}

async function addWordsWithClient(client, targetUser, words, options = {}) {
    const entries = normalizeWordInputs(words);
    const user = await requireUserByUsername(client, targetUser);
    const duplicateInputWords = new Set();
    const seen = new Set();
    for (const entry of entries) {
        if (seen.has(entry.word)) duplicateInputWords.add(entry.word);
        seen.add(entry.word);
    }
    const existingRows = await getWordsForUserWithClient(client, user.username);
    const duplicateWords = duplicateValidationEntries(existingRows, user.id, entries);
    const duplicateWordSet = new Set(duplicateWords.map(item => item.word));
    if (duplicateWordSet.size && !options.skipDuplicateWords && !options.confirmNewMeanings) {
        return {
            success: false,
            code: 'DUPLICATE_WORD_CONFIRMATION_REQUIRED',
            count: 0,
            errors: [],
            duplicateWords,
        };
    }
    if (duplicateWordSet.size && options.confirmNewMeanings) {
        const missingMeaning = entries.filter(entry => duplicateWordSet.has(entry.word) && !entry.meaningZh);
        if (missingMeaning.length) {
            return {
                success: false,
                code: 'NEW_MEANING_REQUIRES_MEANING',
                count: 0,
                errors: [],
                duplicateWords,
                missingWords: missingMeaning.map(entry => entry.word),
            };
        }
    }
    let entriesToAdd = options.skipDuplicateWords
        ? entries.filter(entry => !duplicateWordSet.has(entry.word) && !duplicateInputWords.has(entry.word))
        : entries;
    // A repeated confirmation (including a retry after a partial save) must not
    // create a second record for the same selected meaning.
    if (options.selectedSenseFlow) {
        const saved = existingRows.filter(row => entriesToAdd.some(entry =>
            row.word.toLowerCase() === entry.word && row.meaning_en === entry.meaning && row.meaning_zh === entry.meaningZh));
        if (saved.length) {
            const { data: jobs, error } = await client.from('question_generation_jobs').select('word_id')
                .eq('user_id', user.id).in('word_id', saved.map(row => row.id));
            ensureNoError(error, 'addWords.existingGenerationJobs');
            const queued = new Set((jobs || []).map(job => job.word_id));
            const missing = saved.filter(row => !queued.has(row.id)).map(row => ({user_id:user.id,word_id:row.id,
                status:'pending',reason:'word_entry',attempt_count:0,next_attempt_at:row.entered_at}));
            if (missing.length) {
                const { error: jobError } = await client.from('question_generation_jobs')
                    .upsert(missing, { onConflict:'word_id', ignoreDuplicates:true });
                ensureNoError(jobError, 'addWords.recoverGenerationJobs');
            }
        }
        entriesToAdd = entriesToAdd.filter(entry => !saved.some(row => row.word.toLowerCase() === entry.word
            && row.meaning_en === entry.meaning && row.meaning_zh === entry.meaningZh));
    }
    const errors = [];
    let count = 0;

    for (const entry of entriesToAdd) {
        try {
            await addWordWithClient(client, {
                username: targetUser,
                ...entry,
                selectedSenseFlow: Boolean(options.selectedSenseFlow),
                translateMeaning: async meaning => {
                    const translated = await (options.translateWords || translateSupabaseWords)([meaning]);
                    return String(translated?.[String(meaning).trim().toLowerCase()] || '').trim();
                },
            });
            count++;
        } catch (error) {
            errors.push(`${entry.word}: ${error.message}`);
        }
    }

    return {
        count,
        success: errors.length === 0,
        errors,
        ...(errors.length ? { error: `Some words failed to add: ${errors.join('; ')}` } : {}),
        skippedDuplicateWords: options.skipDuplicateWords ? [...duplicateInputWords] : [],
    };
}

function requireTestId(testId) {
    const value = String(testId || '').trim();
    if (!value) throw new Error('TEST_ID_REQUIRED');
    return value;
}

function requireQuestions(questions) {
    if (!Array.isArray(questions) || questions.length === 0) throw new Error('QUESTIONS_REQUIRED');
    return questions;
}

function assertFormalQuizSessionQuestions(testId, questions) {
    if (!isRealAssessment(testId)) return;
    assertFormalQuizQuestions(questions);
}

function normalizeFormalChallengeQuestion(question) {
    const meaningId = String(question?.meaningId || question?.meaning_id || '').trim();
    const cacheQuestionId = String(question?.cacheRecordId || question?.cache_question_id || '').trim();
    const stem = String(question?.context || question?.stem || question?.question_text || '').trim();
    if (!meaningId || !cacheQuestionId || !stem) throw new Error('FORMAL_CHALLENGE_QUESTION_CANONICAL_IDS_REQUIRED');
    const aiAuditStatus = String(question?.aiAuditStatus || question?.ai_audit_status || '').trim();
    return {
        ...question,
        meaning_id: meaningId,
        cache_question_id: cacheQuestionId,
        stem,
        question_fingerprint: String(question?.questionFingerprint || question?.question_fingerprint || '').trim() || null,
        ...(aiAuditStatus ? { ai_audit_status: aiAuditStatus } : {}),
    };
}

function assertFormalChallengeQuestionsRenderable(questions) {
    if (questions.some(question => {
        const options = question?.options;
        const answer = String(question?.answer || question?.correctAnswer || '').trim().toUpperCase();
        return Number(question?.type) !== 1
            || !String(question?.context || question?.stem || '').trim()
            || !Array.isArray(options)
            || options.length !== 4
            || !options.every(option => /^[A-D]\.\s+\S/.test(String(option || '').trim()))
            || !['A', 'B', 'C', 'D'].includes(answer);
    })) {
        throw new Error('FORMAL_QUIZ_RENDERABLE_REQUIRED');
    }
    if (questions.some(question => {
        const meanings = Array.isArray(question?.optionMeanings) ? question.optionMeanings : [];
        const normalizedMeanings = meanings.map(value => String(value || '').trim().toLowerCase());
        return !String(question?.questionFingerprint || question?.question_fingerprint || '').trim()
            || meanings.length !== 4
            || normalizedMeanings.some(value => !value);
    })) {
        throw new Error('FORMAL_QUIZ_QUALITY_REQUIRED');
    }
    for (const question of questions) {
        const answer = String(question.answer || question.correctAnswer || '').trim().toUpperCase();
        const answerIndex = 'ABCD'.indexOf(answer);
        const optionMeanings = Array.isArray(question.optionMeanings) ? question.optionMeanings : [];
        const readinessIssues = getCacheQuestionReadinessIssues({
            record_id: question.cacheRecordId || question.cache_question_id,
            fields: {
                word_record_id: question.wordRecordId || question.sourceRecordId || question.meaningId,
                word: question.word,
                level: question.level || '',
                quality_status: 'ready',
                cache_state: 'active',
                question_fingerprint: question.questionFingerprint || question.question_fingerprint,
                question_type: question.type,
                question_text: question.context || question.stem,
                context_cn: question.contextCN,
                options: question.options,
                answer,
                option_meanings: optionMeanings,
                correct_meaning: question.correctMeaning || question.correct_meaning || optionMeanings[answerIndex],
                ai_audit_status: question.aiAuditStatus || question.ai_audit_status || '',
                source_version: question.sourceVersion || question.source_version || '',
                teaching_analysis: question.teachingAnalysis || null,
            },
        });
        const formalQualityIssues = readinessIssues.filter(issue => issue !== 'missing_generated_at');
        if (formalQualityIssues.length) throw new Error('FORMAL_QUIZ_QUALITY_REQUIRED: ' + formalQualityIssues.join(','));
    }
}

async function createFormalQuizChallengeWithClient(client, options = {}) {
    const username = String(options.username || '').trim();
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) throw new Error(`USER_NOT_FOUND: ${username}`);
    const testId = requireTestId(options.testId);
    const questions = options.questions;
    assertFormalQuizQuestions(questions);
    assertFormalChallengeQuestionsRenderable(questions);
    const payload = {
        p_user_id: user.id,
        p_test_id: testId,
        p_level: String(options.level || '').trim(),
        p_questions: questions.map(normalizeFormalChallengeQuestion),
    };
    if (options.now !== undefined && options.now !== null) payload.p_now = options.now;
    const { data, error } = await client.rpc('create_formal_quiz_challenge', payload);
    ensureNoError(error, 'createFormalQuizChallenge');
    return data;
}


function normalizeFormalChallengeProgress(progress) {
    return {
        revision: Math.max(0, Number(progress?.revision) || 0),
        currentQuestion: Math.max(0, Number(progress?.currentQuestion) || 0),
        answers: Array.isArray(progress?.answers) ? progress.answers : [],
    };
}

function hasFourFormalOptions(options) {
    return Array.isArray(options)
        && options.length === 4
        && options.every(option => /^[A-D]\.\s+\S/.test(String(option || '').trim()));
}

function hydrateFormalChallengeSnapshot(snapshot, row, cacheRow, wordRow) {
    const nestedSnapshot = snapshot?.question_snapshot;
    const persistedSnapshot = nestedSnapshot && typeof nestedSnapshot === 'object' && !Array.isArray(nestedSnapshot)
        ? nestedSnapshot
        : snapshot;
    const cachedOptions = Array.isArray(cacheRow?.options) ? cacheRow.options : [];
    const question = {
        ...(persistedSnapshot && typeof persistedSnapshot === 'object' && !Array.isArray(persistedSnapshot) ? persistedSnapshot : {}),
        id: row.id,
        ordinal: row.ordinal,
        meaningId: row.meaning_id,
        cacheRecordId: row.cache_question_id,
        stem: row.stem,
    };
    if (!hasFourFormalOptions(question.options) && hasFourFormalOptions(cachedOptions)) {
        question.options = cachedOptions;
    }
    if (!question.context && cacheRow?.question_text) question.context = cacheRow.question_text;
    if (Number(question.type) === 1 && question.context) {
        question.context = normalizeArticleContext(question.context).text;
    }
    if (!question.answer && cacheRow?.answer) question.answer = cacheRow.answer;
    if (!question.type && cacheRow?.question_type) question.type = Number(cacheRow.question_type);
    const cachedMeanings = validChineseMeanings(cacheRow?.option_meanings);
    if (!validChineseMeanings(question.optionMeanings) && cachedMeanings) {
        question.optionMeanings = cachedMeanings;
    }
    const answerIndex = 'ABCD'.indexOf(String(question.answer || '').trim().toUpperCase());
    const correctMeaning = String(question.correctMeaning || cacheRow?.correct_meaning
        || question.optionMeanings?.[answerIndex] || '').trim();
    if (!hasCompleteChineseContext(question.context || row.stem, question.contextCN, correctMeaning)
        && hasCompleteChineseContext(question.context || row.stem, cacheRow?.context_zh, correctMeaning)) {
        question.contextCN = cacheRow.context_zh;
    }
    if (!hasMeaningfulChineseMeaning(question.correctMeaning) && hasMeaningfulChineseMeaning(correctMeaning)) {
        question.correctMeaning = correctMeaning;
    }
    if (!String(question.word || '').trim() && wordRow?.word) question.word = wordRow.word;
    if (!String(question.wordRecordId || '').trim() && wordRow?.feishu_record_id) {
        question.wordRecordId = wordRow.feishu_record_id;
    }
    question.source = 'question_cache';
    return question;
}

async function getFormalQuizChallengeWithClient(client, username, testId) {
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return null;
    const normalizedTestId = requireTestId(testId);
    const { data: challenge, error: challengeError } = await client
        .from('quiz_challenges')
        .select('*')
        .eq('test_id', normalizedTestId)
        .eq('user_id', user.id)
        .maybeSingle();
    ensureNoError(challengeError, 'getFormalQuizChallenge');
    if (!challenge) return null;
    const { data: questionRows, error: questionError } = await client
        .from('quiz_challenge_questions')
        .select('*')
        .eq('challenge_id', challenge.id)
        .order('ordinal', { ascending: true });
    ensureNoError(questionError, 'getFormalQuizChallenge.questions');
    const cacheIds = [...new Set((questionRows || []).map(row => row.cache_question_id).filter(Boolean))];
    const wordById = await getWordsByIdWithClient(client, (questionRows || []).map(row => row.meaning_id));
    let cacheById = new Map();
    if (cacheIds.length) {
        const { data: cacheRows, error: cacheError } = await client
            .from('question_cache')
            .select('id, question_type, question_text, options, answer, option_meanings, teaching_analysis, context_zh, correct_meaning')
            .in('id', cacheIds);
        ensureNoError(cacheError, 'getFormalQuizChallenge.cacheQuestions');
        cacheById = new Map((cacheRows || []).map(row => [row.id, row]));
    }
    return {
        ...challenge,
        challenge_id: challenge.id,
        progress: normalizeFormalChallengeProgress(challenge.session_state),
        questions: (questionRows || []).map(row => hydrateFormalChallengeSnapshot(
            row.question_snapshot,
            row,
            cacheById.get(row.cache_question_id),
            wordById.get(row.meaning_id)
        )),
    };
}

async function updateFormalQuizChallengeProgressWithClient(client, username, testId, progress) {
    if (!Number.isInteger(progress?.baseRevision) || progress.baseRevision < 0) throw syncStateError('SYNC_VERSION_REQUIRED');
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return null;
    const existing = await client.from('quiz_challenges').select('id, session_state')
        .eq('test_id', requireTestId(testId)).eq('user_id', user.id).eq('status', 'active').maybeSingle();
    ensureNoError(existing.error, 'updateFormalQuizChallengeProgress.lookup');
    if (!existing.data) return null;
    const current = normalizeFormalChallengeProgress(existing.data.session_state);
    if (current.revision !== progress.baseRevision) throw syncStateError('QUIZ_PROGRESS_CONFLICT');
    const state = { ...existing.data.session_state, ...normalizeFormalChallengeProgress(progress), revision: current.revision + 1 };
    const { data, error } = await client.from('quiz_challenges').update({ session_state: state })
        .eq('id', existing.data.id).eq('user_id', user.id).eq('status', 'active')
        .eq('session_state', JSON.stringify(existing.data.session_state))
        .select('*').maybeSingle();
    ensureNoError(error, 'updateFormalQuizChallengeProgress');
    if (!data) throw syncStateError('QUIZ_PROGRESS_CONFLICT');
    return { ...data, progress: normalizeFormalChallengeProgress(data.session_state) };
}

async function completeFormalQuizChallengeWithClient(client, username, testId) {
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return null;
    const normalizedTestId = requireTestId(testId);
    const { data: completed, error: completeError } = await client
        .from('quiz_challenges')
        .update({ status: 'submitted', submitted_at: toIsoString(Date.now()) })
        .eq('test_id', normalizedTestId)
        .eq('user_id', user.id)
        .eq('status', 'active')
        .select('*')
        .maybeSingle();
    ensureNoError(completeError, 'completeFormalQuizChallenge');
    if (completed) return completed;

    const { data: existing, error: existingError } = await client
        .from('quiz_challenges')
        .select('*')
        .eq('test_id', normalizedTestId)
        .eq('user_id', user.id)
        .maybeSingle();
    ensureNoError(existingError, 'completeFormalQuizChallenge');
    return existing?.status === 'submitted' ? existing : null;
}

async function invalidateFormalQuizQuestionWithClient(client, options = {}) {
    const username = String(options.username || '').trim();
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return null;
    const testId = requireTestId(options.testId);
    const challengeQuestionId = String(options.challengeQuestionId || options.challenge_question_id || '').trim();
    if (!challengeQuestionId) throw new Error('FORMAL_CHALLENGE_QUESTION_ID_REQUIRED');
    const reason = String(options.reason || '').trim();
    if (!reason) throw new Error('FORMAL_CHALLENGE_INVALID_REASON_REQUIRED');
    const { data, error } = await client.rpc('invalidate_formal_quiz_question', {
        p_user_id: user.id,
        p_test_id: testId,
        p_challenge_question_id: challengeQuestionId,
        p_reason: reason,
    });
    ensureNoError(error, 'invalidateFormalQuizQuestion');
    return data;
}

async function replaceFormalQuizQuestionWithClient(client, options = {}) {
    const username = String(options.username || '').trim();
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return null;
    const testId = requireTestId(options.testId);
    const challengeQuestionId = String(options.challengeQuestionId || options.challenge_question_id || '').trim();
    const cacheQuestionId = String(options.cacheQuestionId || options.cache_question_id || '').trim();
    const stem = String(options.stem || '').trim();
    const questionSnapshot = options.questionSnapshot || options.question_snapshot;
    if (!challengeQuestionId || !cacheQuestionId) throw new Error('FORMAL_REPLACEMENT_ID_REQUIRED');
    if (!stem || !questionSnapshot || typeof questionSnapshot !== 'object' || Array.isArray(questionSnapshot)) {
        throw new Error('FORMAL_REPLACEMENT_QUESTION_INVALID');
    }
    const args = {
        p_user_id: user.id,
        p_test_id: testId,
        p_challenge_question_id: challengeQuestionId,
        p_cache_question_id: cacheQuestionId,
        p_stem: stem,
        p_question_fingerprint: String(options.questionFingerprint || options.question_fingerprint || '').trim() || null,
        p_question_snapshot: questionSnapshot,
    };
    if (options.now !== undefined && options.now !== null) args.p_now = options.now;
    const { data, error } = await client.rpc('replace_formal_quiz_question', args);
    ensureNoError(error, 'replaceFormalQuizQuestion');
    return data;
}
async function getActiveFormalQuizChallengeWithClient(client, username, options = {}) {
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return null;
    const { data, error } = await client
        .from('quiz_challenges')
        .select('test_id')
        .eq('user_id', user.id)
        .eq('mode', options.mode === 'practice' ? 'practice' : 'real')
        .eq('status', 'active')
        .gt('expires_at', toIsoString(options.now ? options.now() : Date.now()))
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
    ensureNoError(error, 'getActiveFormalQuizChallenge');
    return data ? getFormalQuizChallengeWithClient(client, username, data.test_id) : null;
}

async function saveQuizSessionWithClient(client, username, testId, questions, options = {}) {
    const user = await requireUserByUsername(client, username);
    const normalizedTestId = requireTestId(testId);
    const sessionQuestions = requireQuestions(questions);
    assertFormalQuizSessionQuestions(normalizedTestId, sessionQuestions);
    const createdAt = toIsoString(options.now ? options.now() : Date.now());
    const expiresAt = toIsoString(toMillis(createdAt) + QUIZ_SESSION_TTL_MS);
    const row = {
        test_id: normalizedTestId,
        user_id: user.id,
        questions: sessionQuestions,
        created_at: createdAt,
        expires_at: expiresAt,
        session_state: options.progress || { currentQuestion: 0, answers: [] },
    };
    const { data, error } = await client
        .from('quiz_sessions')
        .upsert(row, { onConflict: 'test_id' })
        .select('*')
        .single();
    ensureNoError(error, 'saveQuizSession');
    return data;
}

async function getQuizSessionWithClient(client, username, testId, options = {}) {
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return null;
    const { data, error } = await client
        .from('quiz_sessions')
        .select('*')
        .eq('test_id', requireTestId(testId))
        .eq('user_id', user.id)
        .gt('expires_at', toIsoString(options.now ? options.now() : Date.now()))
        .maybeSingle();
    ensureNoError(error, 'getQuizSession');
    if (!data) return null;
    return {
        ...data,
        questions: Array.isArray(data.questions) ? data.questions : [],
    };
}

async function getActiveQuizSessionWithClient(client, username, mode = 'real', options = {}) {
    if (mode && typeof mode === 'object') {
        options = mode;
        mode = 'real';
    }
    const normalizedMode = normalizeAssessmentMode(mode || 'real');
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return null;
    let query = client
        .from('quiz_sessions')
        .select('test_id, user_id, questions, created_at, expires_at, session_state')
        .eq('user_id', user.id)
        .gt('expires_at', toIsoString(options.now ? options.now() : Date.now()));

    query = normalizedMode === 'test'
        ? query.like('test_id', 'test-%')
        : query.not('test_id', 'like', 'test-%');

    const { data, error } = await query
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
    ensureNoError(error, 'getActiveQuizSession');
    const activeSession = data;
    if (!activeSession) return null;
    return {
        ...activeSession,
        questions: Array.isArray(activeSession.questions) ? activeSession.questions : [],
        progress: activeSession.session_state && typeof activeSession.session_state === 'object'
            ? activeSession.session_state
            : { currentQuestion: 0, answers: [] },
    };
}

async function updateQuizSessionProgressWithClient(client, username, testId, progress) {
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return null;
    const normalizedTestId = requireTestId(testId);
    if (isRealAssessment(normalizedTestId)) {
        const { data: session, error: sessionError } = await client
            .from('quiz_sessions')
            .select('questions')
            .eq('test_id', normalizedTestId)
            .eq('user_id', user.id)
            .maybeSingle();
        ensureNoError(sessionError, 'updateQuizSessionProgress.getSession');
        if (session) {
            assertFormalQuizSessionQuestions(
                normalizedTestId,
                Array.isArray(session.questions) ? session.questions : []
            );
        }
    }
    const state = {
        currentQuestion: Math.max(0, Number(progress?.currentQuestion) || 0),
        answers: Array.isArray(progress?.answers) ? progress.answers : [],
    };
    const { data, error } = await client
        .from('quiz_sessions')
        .update({ session_state: state })
        .eq('test_id', normalizedTestId)
        .eq('user_id', user.id)
        .select('*')
        .maybeSingle();
    ensureNoError(error, 'updateQuizSessionProgress');
    return data;
}

async function deleteQuizSessionWithClient(client, username, testId) {
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) return { deleted: 0 };
    const { data, error } = await client
        .from('quiz_sessions')
        .delete()
        .eq('test_id', requireTestId(testId))
        .eq('user_id', user.id)
        .select('test_id');
    ensureNoError(error, 'deleteQuizSession');
    return { deleted: (data || []).length };
}

async function cleanupExpiredQuizSessionsWithClient(client, options = {}) {
    const { data, error } = await client
        .from('quiz_sessions')
        .delete()
        .lt('expires_at', toIsoString(options.now ? options.now() : Date.now()))
        .select('test_id');
    ensureNoError(error, 'cleanupExpiredQuizSessions');
    return { deleted: (data || []).length };
}


function statsAssessmentRow(row) {
    return toFeishuAssessmentRecord(row, { username: '' });
}

function isCorrectStatsValue(value) {
    return String(value || '').trim().toLowerCase() === 'correct';
}

function summarizeSupabaseWordProgress(words, assessments) {
    const groups = new Map();
    for (const word of words || []) {
        const key = String(word.word || '').trim().toLowerCase();
        if (!key) continue;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(word);
    }

    const counts = { mastered: 0, consolidating: 0, recognized: 0, unseen: 0 };
    const meaningStageCounts = { entered: 0, consolidating: 0, mastered: 0 };
    for (const meaningRows of groups.values()) {
        const evaluations = meaningRows.map(word => {
            const evidence = (assessments || [])
                .filter(assessment => assessment.word_id === word.id
                    || (word.feishu_record_id && assessment.source_word_record_id === word.feishu_record_id))
                .filter(assessment => assessment.is_correct !== null && assessment.is_correct !== undefined)
                .map(statsAssessmentRow);
            return resolveSavedMastery(word.mastery_status, evaluateMeaningMastery(evidence, isCorrectStatsValue));
        });
        for (const meaning of evaluations) {
            meaningStageCounts[meaning.mastered ? 'mastered' : meaning.stage === 'unseen' ? 'entered' : 'consolidating']++;
        }
        const stage = evaluations.every(item => item.mastered)
            ? 'mastered'
            : evaluations.some(item => item.mastered || item.stage === 'consolidating')
                ? 'consolidating'
                : evaluations.some(item => item.stage === 'recognized')
                    ? 'recognized'
                    : 'unseen';
        counts[stage]++;
    }

    const totalWords = groups.size;
    return {
        totalWords,
        totalMeanings: (words || []).length,
        masteredWords: counts.mastered,
        consolidatingWords: counts.consolidating,
        recognizedWords: counts.recognized,
        unseenWords: counts.unseen,
        pendingWords: totalWords - counts.mastered,
        masteryStageCounts: counts,
        meaningStageCounts,
    };
}

async function getStatsWordsWithClient(client, user) {
    return getQuizWordsForUserWithClient(client, user.username, undefined, { user });
}

async function getStatsAssessmentsWithClient(client, user) {
    return getQuizAssessmentsForUserWithClient(client, user.username, { user });
}

async function getStatsWithClient(client, username) {
    const user = await getUserByUsernameWithClient(client, username);
    if (!user) {
        return {
            user: username,
            totalWords: 0,
            totalMeanings: 0,
            masteredWords: 0,
            recognizedWords: 0,
            consolidatingWords: 0,
            unseenWords: 0,
            pendingWords: 0,
            masteryStageCounts: { mastered: 0, consolidating: 0, recognized: 0, unseen: 0 },
            meaningStageCounts: { entered: 0, consolidating: 0, mastered: 0 },
            totalTests: 0,
            totalQuestions: 0,
            correctCount: 0,
            accuracyRate: '0.0%',
            lastTestTime: null,
        };
    }

    const [words, assessments] = await Promise.all([
        getStatsWordsWithClient(client, user),
        getStatsAssessmentsWithClient(client, user),
    ]);
    const submitted = assessments.filter(row => row.is_correct !== null && row.is_correct !== undefined);
    const realRecords = submitted.filter(row => isRealAssessment(row.test_id));
    const quizRecords = realRecords.filter(row => row.assessment_kind !== 'review' && !String(row.test_id || '').match(/^(real|test)-review-/));
    const testIds = new Set(quizRecords.map(row => String(row.test_id || '').trim()).filter(Boolean));
    const correctCount = quizRecords.filter(row => isCorrectStatsValue(row.is_correct)).length;
    const totalQuestions = quizRecords.length;
    const lastTestTime = quizRecords.reduce((max, row) => Math.max(max, toMillis(row.assessed_at)), 0);
    const accuracy = totalQuestions ? (correctCount / totalQuestions) * 100 : 0;
    return {
        user: user.username,
        ...summarizeSupabaseWordProgress(words, realRecords),
        totalTests: testIds.size,
        totalQuestions,
        correctCount,
        accuracyRate: accuracy.toFixed(1) + '%',
        lastTestTime: lastTestTime || null,
    };
}

async function getAllStatsWithClient(client) {
    const users = await fetchAllRows(() => client.from('users').select('username, username_key').order('username_key', { ascending: true }), 'getAllStats.users');
    return Promise.all(users.map(user => getStatsWithClient(client, user.username)));
}

function createSupabaseDataAdapter(client = supabase, { generateDistractors = null, translateWords = null, translateContext = null, generateContext = null, semanticAudit = null, requireSemanticAudit = false } = {}) {
    const distractorGenerator = generateDistractors || (async () => null);
    const contextTranslator = translateContext || translateSupabaseContext;
    const translator = translateWords || (async () => ({}));
    const auth = createSupabaseAuthAdapter(client);
    const admin = createSupabaseAdminAdapter(client);
    const maintenance = createSupabaseMaintenanceAdapter(client, {
        translateWords: translator,
        translateContext: contextTranslator,
    });
    return {
        name: 'supabase',
        canonicalUsernameKey,
        registerUser: auth.register,
        loginUser: auth.login,
        verifyParentLogin: auth.verifyParentLogin,
        getParentCredentialStatus: auth.getParentCredentialStatus,
        setParentCredentials: auth.setParentCredentials,
        initializeParentCredentials: auth.initializeParentCredentials,
        resetChildPassword: auth.resetChildPassword,
        getAllUsers: admin.getAllUsers,
        getReviewWords: admin.getReviewWords,
        markWordForReview: admin.markWordForReview,
        clearWordReview: admin.clearWordReview,
        deleteUserTestData: maintenance.deleteUserTestData,
        backfillTranslations: maintenance.backfillTranslations,
        getUserByUsername: username => getUserByUsernameWithClient(client, username),
        getStats: username => getStatsWithClient(client, username),
        getAllStats: () => getAllStatsWithClient(client),
        getUserLearningSettings: username => getUserLearningSettingsWithClient(client, username),
        updateUserLearningSettings: (username, requestedLevel, options) =>
            updateUserLearningSettingsWithClient(client, username, requestedLevel, options),
        getWordsForUser: (username, level) => getWordsForUserWithClient(client, username, level),
        getQuizWordsForUser: (username, level, options) => getQuizWordsForUserWithClient(client, username, level, options),
        ensureQuizQuestionSupply: (username, ids, { urgent = true } = {}) => urgent
            ? requestChallengeQuestionSupplyWithClient(client, username, ids)
            : requestQuestionCacheRebuildForUserWithClient(client, username, ids),
        getWord: (username, word) => getWordWithClient(client, username, word),
        getWordByRecordId: (recordId, username) => getWordByRecordIdWithClient(client, recordId, username),
        listUserWords: (username, options) => listUserWordsWithClient(client, username, options),
        getAssessmentsForUser: username => getAssessmentsForUserWithClient(client, username),
        getQuizAssessmentsForUser: (username, options) => getQuizAssessmentsForUserWithClient(client, username, options),
        getFormalDisplayEventsForUser: (username, options) => getFormalDisplayEventsForUserWithClient(client, username, options),
        getQuizHistory: (username, mode) => getQuizHistoryWithClient(client, username, mode),
        getAssessmentsForTest: (username, testId) => getAssessmentsForTestWithClient(client, username, testId),
        getMasteryAssessmentsForWords: (username, sourceWordRecordIds) =>
            getMasteryAssessmentsForWordsWithClient(client, username, sourceWordRecordIds),
        getQuestionCache: (username, level, roundType, options) => getQuestionCacheWithClient(client, username, level, roundType, options),
        translateWords: (words, options) => translator(words, options),
        submitAssessment: input => submitAssessmentWithClient(client, input),
        submitAssessments: inputs => submitAssessmentsWithClient(client, inputs),
        getQuizSubmissionMastery: async (username, testId) => {
            const user = await requireUserByUsername(client, username);
            return getQuizSubmissionMasteryWithClient(client, user.id, requireTestId(testId));
        },
        ensureQuizSubmissionMastery: async (username, testId, baseline) => {
            const user = await requireUserByUsername(client, username);
            return ensureQuizSubmissionMasteryWithClient(client, user.id, requireTestId(testId), baseline);
        },
        saveQuizSubmissionMasteryResult: async (username, testId, result) => {
            const user = await requireUserByUsername(client, username);
            return saveQuizSubmissionMasteryResultWithClient(client, user.id, requireTestId(testId), result);
        },
        updateWordMastery: (username, word, newMasteryStatus, options) =>
            updateWordMasteryWithClient(client, username, word, newMasteryStatus, options),
        incrementCacheUsedCount: cacheId => incrementCacheUsedCountWithClient(client, cacheId),
        applyQuizCacheLifecycle: input => applyQuizCacheLifecycleWithClient(client, input),
        getQuestionCacheStatus: username => getQuestionCacheStatusWithClient(client, username),
        getGameState: username => getGameStateWithClient(client, username),
        creditGameReward: (username, testId, reward) => creditGameRewardWithClient(client, username, testId, reward),
        updateWord: (username, word, fields) => updateWordWithClient(client, username, word, fields),
        deleteWord: (username, word, options) => deleteWordWithClient(client, username, word, options),
        deleteWords: (username, recordIds) => deleteWordsWithClient(client, username, recordIds),
        updateMultiDefinition: (username, words) => updateMultiDefinitionWithClient(client, username, words),
        validateWords: (targetUser, words) => validateWordsWithClient(client, targetUser, words),
        saveGameState: (username, value) => saveGameStateWithClient(client, username, value),
        getQuestionCacheDiagnostics: username => getQuestionCacheDiagnosticsWithClient(client, username),
        deleteQuestionCacheRows: (username, type) => deleteQuestionCacheRowsWithClient(client, username, type),
        requestQuestionCacheRebuildForUser: username => requestQuestionCacheRebuildForUserWithClient(client, username),
        rebuildQuestionCacheForUser: username => rebuildQuestionCacheForUserWithClient(client, username, distractorGenerator, translator, contextTranslator, generateContext, semanticAudit, requireSemanticAudit),
        addWord: input => addWordWithClient(client, input),
        addWords: (targetUser, words, options) => addWordsWithClient(client, targetUser, words, { ...options, translateWords: translator }),
        saveQuizSession: (username, testId, questions, options) =>
            saveQuizSessionWithClient(client, username, testId, questions, options),
        getQuizSession: (username, testId, options) =>
            getQuizSessionWithClient(client, username, testId, options),
        deleteQuizSession: (username, testId) =>
            deleteQuizSessionWithClient(client, username, testId),
        getActiveQuizSession: (username, mode, options) =>
            getActiveQuizSessionWithClient(client, username, mode, options),
        updateQuizSessionProgress: (username, testId, progress) =>
            updateQuizSessionProgressWithClient(client, username, testId, progress),
        getFormalQuizChallenge: (username, testId) =>
            getFormalQuizChallengeWithClient(client, username, testId),
        updateFormalQuizChallengeProgress: (username, testId, progress) =>
            updateFormalQuizChallengeProgressWithClient(client, username, testId, progress),
        completeFormalQuizChallenge: (username, testId) =>
            completeFormalQuizChallengeWithClient(client, username, testId),
        invalidateFormalQuizQuestion: input => invalidateFormalQuizQuestionWithClient(client, input),
        replaceFormalQuizQuestion: input => replaceFormalQuizQuestionWithClient(client, input),
        createFormalQuizChallenge: input => createFormalQuizChallengeWithClient(client, input),
        cleanupExpiredQuizSessions: options =>
            cleanupExpiredQuizSessionsWithClient(client, options),
        createReviewRound: input => createReviewRoundWithLock(client, input),
        getActiveFormalQuizChallenge: (username, options) =>
            getActiveFormalQuizChallengeWithClient(client, username, options),
        getActiveReviewRound: input => getActiveReviewRoundWithClient(client, input),
        deferReviewRound: input => deferReviewRoundWithClient(client, input),
        getReviewSummary: input => getReviewSummaryWithClient(client, input),
        prebuildWrongQuestionCache: input => prebuildWrongQuestionCacheWithClient(client, input, distractorGenerator, translator, contextTranslator, generateContext, semanticAudit, requireSemanticAudit),
        submitReviewRound: input => submitReviewRoundWithClient(client, input),
    };
}

const defaultAdapter = createSupabaseDataAdapter(supabase, { generateDistractors: generateSupabaseDistractors, translateWords: translateSupabaseWords, translateContext: translateSupabaseContext, generateContext: generateReplacementContextWithAI, semanticAudit: auditUniqueAnswer, requireSemanticAudit: true });

module.exports = {
    name: 'supabase',
    canonicalUsernameKey,
    createSupabaseDataAdapter,
    registerUser: defaultAdapter.registerUser,
    loginUser: defaultAdapter.loginUser,
    verifyParentLogin: defaultAdapter.verifyParentLogin,
    getParentCredentialStatus: defaultAdapter.getParentCredentialStatus,
    setParentCredentials: defaultAdapter.setParentCredentials,
    initializeParentCredentials: defaultAdapter.initializeParentCredentials,
    resetChildPassword: defaultAdapter.resetChildPassword,
    getAllUsers: defaultAdapter.getAllUsers,
    getReviewWords: defaultAdapter.getReviewWords,
    markWordForReview: defaultAdapter.markWordForReview,
    clearWordReview: defaultAdapter.clearWordReview,
    deleteUserTestData: defaultAdapter.deleteUserTestData,
    backfillTranslations: defaultAdapter.backfillTranslations,
    hydrateFormalChallengeSnapshot,
    buildCacheQuestionRowsForWord,
    buildOptionMeanings,
    generateReplacementContextWithAI,
    getUserByUsername: defaultAdapter.getUserByUsername,
    getStats: defaultAdapter.getStats,
    getAllStats: defaultAdapter.getAllStats,
    getUserLearningSettings: defaultAdapter.getUserLearningSettings,
    updateUserLearningSettings: defaultAdapter.updateUserLearningSettings,
    getWordsForUser: defaultAdapter.getWordsForUser,
    getQuizWordsForUser: defaultAdapter.getQuizWordsForUser,
    ensureQuizQuestionSupply: defaultAdapter.ensureQuizQuestionSupply,
    getWord: defaultAdapter.getWord,
    getWordByRecordId: defaultAdapter.getWordByRecordId,
    listUserWords: defaultAdapter.listUserWords,
    getAssessmentsForUser: defaultAdapter.getAssessmentsForUser,
    getQuizAssessmentsForUser: defaultAdapter.getQuizAssessmentsForUser,
    getFormalDisplayEventsForUser: defaultAdapter.getFormalDisplayEventsForUser,
    getQuizHistory: defaultAdapter.getQuizHistory,
    getAssessmentsForTest: defaultAdapter.getAssessmentsForTest,
    getMasteryAssessmentsForWords: defaultAdapter.getMasteryAssessmentsForWords,
    getQuestionCache: defaultAdapter.getQuestionCache,
    translateWords: defaultAdapter.translateWords,
    submitAssessment: defaultAdapter.submitAssessment,
    submitAssessments: defaultAdapter.submitAssessments,
    getQuizSubmissionMastery: defaultAdapter.getQuizSubmissionMastery,
    ensureQuizSubmissionMastery: defaultAdapter.ensureQuizSubmissionMastery,
    saveQuizSubmissionMasteryResult: defaultAdapter.saveQuizSubmissionMasteryResult,
    updateWordMastery: defaultAdapter.updateWordMastery,
    incrementCacheUsedCount: defaultAdapter.incrementCacheUsedCount,
    applyQuizCacheLifecycle: defaultAdapter.applyQuizCacheLifecycle,
    getQuestionCacheStatus: defaultAdapter.getQuestionCacheStatus,
    getGameState: defaultAdapter.getGameState,
    creditGameReward: defaultAdapter.creditGameReward,
    updateWord: defaultAdapter.updateWord,
    deleteWord: defaultAdapter.deleteWord,
    deleteWords: defaultAdapter.deleteWords,
    updateMultiDefinition: defaultAdapter.updateMultiDefinition,
    validateWords: defaultAdapter.validateWords,
    saveGameState: defaultAdapter.saveGameState,
    getQuestionCacheDiagnostics: defaultAdapter.getQuestionCacheDiagnostics,
    deleteQuestionCacheRows: defaultAdapter.deleteQuestionCacheRows,
    requestQuestionCacheRebuildForUser: defaultAdapter.requestQuestionCacheRebuildForUser,
    rebuildQuestionCacheForUser: defaultAdapter.rebuildQuestionCacheForUser,
    addWord: defaultAdapter.addWord,
    addWords: defaultAdapter.addWords,
    saveQuizSession: defaultAdapter.saveQuizSession,
    getQuizSession: defaultAdapter.getQuizSession,
    getActiveQuizSession: defaultAdapter.getActiveQuizSession,
    updateQuizSessionProgress: defaultAdapter.updateQuizSessionProgress,
    deleteQuizSession: defaultAdapter.deleteQuizSession,
    cleanupExpiredQuizSessions: defaultAdapter.cleanupExpiredQuizSessions,
    createReviewRound: defaultAdapter.createReviewRound,
    getActiveReviewRound: defaultAdapter.getActiveReviewRound,
    deferReviewRound: defaultAdapter.deferReviewRound,
    getReviewSummary: defaultAdapter.getReviewSummary,
    prebuildWrongQuestionCache: defaultAdapter.prebuildWrongQuestionCache,
    createFormalQuizChallenge: defaultAdapter.createFormalQuizChallenge,
    getFormalQuizChallenge: defaultAdapter.getFormalQuizChallenge,
    updateFormalQuizChallengeProgress: defaultAdapter.updateFormalQuizChallengeProgress,
    completeFormalQuizChallenge: defaultAdapter.completeFormalQuizChallenge,
    invalidateFormalQuizQuestion: defaultAdapter.invalidateFormalQuizQuestion,
    replaceFormalQuizQuestion: defaultAdapter.replaceFormalQuizQuestion,
    getActiveFormalQuizChallenge: defaultAdapter.getActiveFormalQuizChallenge,
    submitReviewRound: defaultAdapter.submitReviewRound,
};
