const crypto = require('crypto');

const {
    buildQuizWordQueue,
    buildChallengeCandidates,
    buildActiveDisplayStemsByMeaning,
    buildRecentQuestionTextsByWord,
    isCorrectField,
    learningDay,
    selectCachedQuestionsForWordQueue,
} = require('./quiz-word-queue');
const { createAssessmentId, getAssessmentMode, isRealAssessment } = require('./assessment-mode');
const {
    assertFormalQuizQuestions,
} = require('./formal-quiz-session');
const { calculateGameReward } = require('./game-reward');
const { normalizeLevel } = require('./learning-level');
const { WORD_QUIZ_COOLDOWN_MS } = require('./quiz-cooldown');
const { hasMeaningfulChineseMeaning, isBadQuizWord, isQuestionQualityAcceptable, getAmbiguousFillInAnswerLetters } = require('./question-quality');
const { generateElementaryTemplateContext } = require('./elementary-context');
const { assessmentTimestamp, isSubmittedFormalQuiz, normalizeMasteryStem, normalizeSubmittedAnswer } = require('./mastery-evidence');
const { evaluateMeaning } = require('./mastery-service');
const { emptyFeedback, buildSubmissionMasteryBaseline, deriveSubmissionMasteryFeedback } = require('./submission-mastery-feedback');
const { getSelectedSenseContextStage, hasSelectedSenseFlowFlag } = require('./selected-sense-flow');

const ANSWER_LETTERS = ['A', 'B', 'C', 'D'];


function toMillis(value) {
    if (value === undefined || value === null || value === '') return 0;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return numeric;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
}

function sourceRecordId(row) {
    return String(row?.feishu_record_id || row?.source_word_record_id || row?.id || '').trim();
}

function submittedAnswerField(row) {
    const answer = String(row?.submitted_answer || '').trim();
    if (!answer) return '';
    if (answer.includes('|')) return answer;
    return row?.answer_confidence ? `${answer}|${row.answer_confidence}` : answer;
}

function isFeishuRecord(row) {
    return row && typeof row === 'object' && row.fields && row.record_id;
}

function normalizeOptionalLevel(level) {
    return normalizeLevel(level, { allowNull: true }) || '';
}

function toFeishuWordRecord(row, { username }) {
    if (isFeishuRecord(row)) return row;
    const recordTime = toMillis(row.entered_at || row.created_at);
    const recordId = sourceRecordId(row);
    return {
        record_id: recordId,
        created_time: recordTime,
        fields: {
            user: row.username || username,
            Word: row.word || '',
            Meaning: row.meaning_en || '',
            CN_Meaning: row.meaning_zh || '',
            POS: row.POS || (Array.isArray(row.parts_of_speech) ? row.parts_of_speech.join(', ') : ''),
            Context: row.context_en || '',
            Context_CN: row.context_zh || '',
            Distractors: JSON.stringify(row.distractors || []),
            Old_Distractors: JSON.stringify(row.old_distractors || []),
            Level: normalizeOptionalLevel(row.level),
            Status: row.mastery_status || '',
            Error_Count: row.error_count ?? 0,
            Quality_Flags: Array.isArray(row.quality_flags) ? row.quality_flags.join(',') : row.quality_flags || '',
            record_time: recordTime,
            remember_time: toMillis(row.remembered_at) || '',
        },
    };
}

function toFeishuAssessmentRecord(row, { username, sourceRecordIdByWordId = new Map() }) {
    if (isFeishuRecord(row)) return row;
    const assessedAt = toMillis(row.assessed_at || row.created_at);
    const wordRecordId = String(
        row.source_word_record_id ||
        sourceRecordIdByWordId.get(row.word_id) ||
        ''
    ).trim();
    return {
        record_id: String(row.feishu_record_id || row.id || '').trim(),
        created_time: assessedAt,
        fields: {
            user: row.username || username,
            test_id: row.test_id || '',
            assessment_kind: row.assessment_kind || '',
            is_real_assessment: row.is_real_assessment !== false,
            meaning_id: row.word_id || '',
            record_id: wordRecordId,
            word: row.word_snapshot || '',
            question_type: row.question_type || '',
            context: row.question_text || '',
            correct_answer: row.correct_answer || '',
            options: JSON.stringify(row.options || []),
            context_cn: row.context_zh || row.context_cn || '',
            option_meanings: JSON.stringify(row.option_meanings || []),
            teaching_analysis: row.teaching_analysis || null,
            test_time: assessedAt,
            level: normalizeOptionalLevel(row.level),
            source: row.source || '',
            is_correct: row.is_correct ?? '',
            your_answer: submittedAnswerField(row),
        },
    };
}

function normalizeFormalDisplayEvent(row, { username, sourceRecordIdByWordId = new Map() }) {
    const meaningId = String(row.meaning_id || row.meaningId || '').trim();
    return {
        id: row.id || '',
        user: row.username || row.user || username,
        meaningId: sourceRecordIdByWordId.get(meaningId) || row.source_record_id || meaningId,
        stem: row.stem || row.question_text || '',
        displayedAt: row.displayed_at || row.displayedAt || row.created_at || '',
        historyExpiresAt: row.history_expires_at || row.historyExpiresAt || '',
        countsForCooldown: row.counts_for_cooldown !== false && row.countsForCooldown !== false,
    };
}

function mergeQuestionTextHistory(...histories) {
    const merged = new Map();
    for (const history of histories) {
        for (const [meaningId, stems] of history || []) {
            if (!merged.has(meaningId)) merged.set(meaningId, new Set());
            for (const stem of stems || []) merged.get(meaningId).add(stem);
        }
    }
    return merged;
}

function toFeishuCacheRow(row, { username }) {
    if (isFeishuRecord(row)) return row;
    const generatedAt = toMillis(row.generated_at || row.created_at);
    const wordRecordId = String(
        row.source_word_record_id ||
        row.word_record_id ||
        row.word_feishu_record_id ||
        row.word_id ||
        ''
    ).trim();
    return {
        record_id: row.id || row.feishu_record_id || sourceRecordId(row),
        created_time: generatedAt,
        fields: {
            meaning_id: row.meaning_id || row.word_id || '',
            user: row.username || username,
            word_record_id: wordRecordId,
            word: row.word || '',
            level: normalizeOptionalLevel(row.level),
            round_type: row.round_type || 'primary',
            quality_status: row.quality_status || 'pending',
            ai_audit_status: row.ai_audit_status || '',
            source_version: row.source_version || '',
            question_fingerprint: row.question_fingerprint || '',
            cache_state: row.cache_state || 'active',
            variant_slot: Number(row.variant_slot || 1),
            available_from: row.available_from || null,
            question_type: row.question_type || '',
            question_text: row.question_text || '',
            context_cn: row.context_zh || '',
            suffix: row.suffix || '',
            options: JSON.stringify(row.options || []),
            answer: row.answer || '',
            option_meanings: JSON.stringify(row.option_meanings || []),
            correct_meaning: row.correct_meaning || '',
            teaching_analysis: row.teaching_analysis || null,
            used_count: Number(row.used_count || 0),
            generated_at: generatedAt,
        },
    };
}

function buildWordSourceIdMap(wordRows) {
    return new Map(
        (wordRows || [])
            .filter((row) => row?.id)
            .map((row) => [row.id, sourceRecordId(row)])
    );
}

function isCorrectAssessmentValue(value) {
    return String(value || '').trim().toLowerCase() === 'correct';
}

function masteryStageToStatus(stage) {
    if (stage === 'mastered') return 'mastered';
    if (stage === 'consolidating') return 'consolidating';
    if (stage === 'recognized') return 'recognized';
    return 'pending';
}

function buildSubmitResult({ testId, results, correct, replacementRequired = false, masteryFeedback = emptyFeedback() }) {
    const total = results.length;
    const mode = getAssessmentMode(testId);
    return {
        alreadySubmitted: false,
        mode,
        results,
        correct,
        total,
        replacementRequired,
        accuracy: total > 0 ? `${((correct / total) * 100).toFixed(1)}%` : '0.0%',
        ...masteryFeedback,
        gameReward: calculateGameReward({
            testId,
            mode,
            correct,
            total,
        }),
    };
}

function filterSelectableWordRows(wordRows) {
    // Mastery is derived from assessment evidence in buildQuizWordQueue.
    return wordRows || [];
}

function fieldText(value) {
    if (value === undefined || value === null) return '';
    if (Array.isArray(value)) return fieldText(value[0]);
    if (typeof value === 'object') return String(value.text ?? value.name ?? value.value ?? value.id ?? '');
    return String(value);
}

function cleanOptionWord(value) {
    return String(value || '').trim().toLowerCase();
}

function validFallbackWord(value) {
    const word = cleanOptionWord(value);
    return Boolean(word && /^[a-z]+(?:[ '-][a-z]+)*$/.test(word) && !isBadQuizWord(word));
}

function conciseFallbackMeaning(value) {
    const candidates = String(value || '').split(/[;；。.!?！？\r\n]+/).map(item => item.trim()).filter(Boolean);
    return candidates.find(hasMeaningfulChineseMeaning) || '';
}

function validFallbackDistractorWord(value) {
    const word = cleanOptionWord(value);
    return Boolean(word && /^[a-z]+(?:'[a-z]+)?$/.test(word) && !isBadQuizWord(word));
}

function rotateOptions(values, seed) {
    const offset = values.length ? Math.abs(seed) % values.length : 0;
    return values.map((_, index) => values[(index + offset) % values.length]);
}

async function buildMeaningFallbackQuestions({ wordRecords, queue, existingQuestions, limit, testId, level, diagnostics = null, meaningOverrides = {} }) {
    const existingRecordIds = new Set((existingQuestions || []).map(question => String(question.record_id || '').trim()).filter(Boolean));
    const recordsById = new Map((wordRecords || []).map(record => [String(record.record_id || '').trim(), record]));
    const fallbackWords = (wordRecords || []).map(record => fieldText(record.fields?.Word).trim().toLowerCase()).filter(validFallbackWord);
    const fallbackDistractors = fallbackWords.filter(validFallbackDistractorWord);
    const elementary = String.fromCharCode(0x5c0f, 0x5b66);
    const juniorHigh = String.fromCharCode(0x4e2d, 0x5b66);
    const normalizedLevel = String(level || '').trim();
    const hasContextCandidate = (queue || []).some(recordId => {
        const record = recordsById.get(String(recordId || '').trim());
        const word = fieldText(record?.fields?.Word).trim().toLowerCase();
        const context = fieldText(record?.fields?.Context).toLowerCase();
        return Boolean(word && context.includes(word));
    });
    const typeQuota = { 1: limit, 3: 0 };
    const counts = { 1: (existingQuestions || []).filter(question => Number(question.type) === 1).length, 3: (existingQuestions || []).filter(question => Number(question.type) === 3).length };
    const usedDistractors = new Set();
    const questions = [];
    for (const recordId of queue || []) {
        if (existingQuestions.length + questions.length >= limit) break;
        if (existingRecordIds.has(recordId)) continue;
        const record = recordsById.get(String(recordId || '').trim());
        if (!record) { if (diagnostics) diagnostics.missingRecord = (diagnostics.missingRecord || 0) + 1; continue; }
        const word = fieldText(record.fields?.Word).trim().toLowerCase();
        const meaning = conciseFallbackMeaning(fieldText(record.fields?.CN_Meaning)) || conciseFallbackMeaning(meaningOverrides[word]);
        if (!validFallbackWord(word)) { if (diagnostics) diagnostics.invalidWord = (diagnostics.invalidWord || 0) + 1; continue; }
        if (!meaning) { if (diagnostics) diagnostics.missingMeaning = (diagnostics.missingMeaning || 0) + 1; continue; }
        const freshDistractors = fallbackDistractors.filter(candidate => candidate !== word && !usedDistractors.has(candidate));
        const recycledDistractors = fallbackDistractors.filter(candidate => candidate !== word);
        const distractors = [...new Set([...freshDistractors, ...recycledDistractors])].slice(0, 3);
        if (distractors.length < 3) { if (diagnostics) diagnostics.insufficientDistractors = (diagnostics.insufficientDistractors || 0) + 1; continue; }
        for (const distractor of distractors) usedDistractors.add(distractor);
        const optionWords = rotateOptions([word, ...distractors], questions.length + word.length);
        const answer = ANSWER_LETTERS[optionWords.indexOf(word)];
        const contextPattern = new RegExp('\\b' + word + '\\b', 'ig');
        const sourceContext = fieldText(record.fields?.Context);
        let fallbackContext = sourceContext;
        let canUseContext = (fallbackContext.match(contextPattern) || []).length === 1;
        if (!canUseContext && normalizedLevel === elementary) {
            fallbackContext = generateElementaryTemplateContext(word, meaning);
            canUseContext = (fallbackContext.match(contextPattern) || []).length === 1;
        }
        const useContext = canUseContext && counts[1] < typeQuota[1];
        const type = useContext ? 1 : (counts[3] < typeQuota[3] ? 3 : 0);
        if (!type) { if (diagnostics) diagnostics.typeQuotaExhausted = (diagnostics.typeQuotaExhausted || 0) + 1; continue; }
        const question = { type, word, context: useContext ? fallbackContext.replace(contextPattern, '_____') : meaning, options: optionWords.map((option, index) => ANSWER_LETTERS[index] + '. ' + option), answer, correctAnswer: answer, correctMeaning: meaning, record_id: recordId, testId };
        if (!isQuestionQualityAcceptable(question)) { if (diagnostics) diagnostics.qualityRejected = (diagnostics.qualityRejected || 0) + 1; continue; }
        counts[type] += 1;
        questions.push(question);
    }
    return questions;
}
function formalAnswerPriority(assessments) {
    const byMeaning = new Map();
    for (const record of assessments.filter(isSubmittedFormalQuiz)) {
        const id = fieldText(record.fields.record_id).trim();
        const time = assessmentTimestamp(record);
        const wrong = !isCorrectField(record.fields.is_correct);
        const item = byMeaning.get(id) || { latestAt: 0, lastWrongAt: 0 };
        if (time) {
            item.latestAt = Math.max(item.latestAt, time);
            if (wrong) item.lastWrongAt = Math.max(item.lastWrongAt, time);
        }
        byMeaning.set(id, item);
    }
    return id => {
        const item = byMeaning.get(id);
        return !item?.lastWrongAt ? 2 : item.lastWrongAt === item.latestAt ? 0 : 1;
    };
}

function formalRoundBucket(assessmentRecords) {
    const byMeaning = new Map();
    for (const record of (assessmentRecords || []).filter(isSubmittedFormalQuiz)) {
        const id = fieldText(record.fields?.record_id).trim();
        const time = assessmentTimestamp(record);
        if (!id || !time) continue;
        const wrong = !isCorrectField(record.fields.is_correct);
        const item = byMeaning.get(id) || { latestAt: 0, latestWrong: false, wrong: false };
        if (time >= item.latestAt) {
            item.latestAt = time;
            item.latestWrong = wrong;
        }
        if (wrong) item.wrong = true;
        byMeaning.set(id, item);
    }
    return id => {
        const item = byMeaning.get(id);
        if (!item) return 3;
        if (item.latestWrong) return 0;
        if (item.wrong) return 1;
        return 2;
    };
}

function yesterdayPreferenceIds(assessmentRecords, displayEvents, now) {
    const day = learningDay(now - 24 * 60 * 60 * 1000);
    const ids = new Set();
    for (const event of displayEvents || []) {
        const time = toMillis(event.displayedAt);
        if (event.countsForCooldown === false || !time || learningDay(time) !== day) continue;
        if (event.meaningId) ids.add(event.meaningId);
    }
    for (const record of (assessmentRecords || []).filter(isSubmittedFormalQuiz)) {
        const time = assessmentTimestamp(record);
        const id = fieldText(record.fields?.record_id).trim();
        if (time && id && learningDay(time) === day) ids.add(id);
    }
    return ids;
}

function planSystemFormalRound({ candidates, assessmentRecords, displayEvents, issuableRecordIds, now, limit = 10 }) {
    const intended = Math.min(limit, candidates.length);
    const cooldownReady = candidates.filter(item => item.eligible);
    const coolingWords = new Set(
        candidates
            .filter(item => !item.eligible && item.word)
            .map(item => String(item.word).trim().toLowerCase())
    );
    const issuable = new Set(issuableRecordIds);
    const bucket = formalRoundBucket(assessmentRecords);
    const yesterday = yesterdayPreferenceIds(assessmentRecords, displayEvents, now);
    const wordKey = item => String(item.word || '').trim().toLowerCase();
    const ranked = [...cooldownReady].sort((left, right) =>
        Number(coolingWords.has(wordKey(left))) - Number(coolingWords.has(wordKey(right)))
        || bucket(left.recordId) - bucket(right.recordId)
        || Number(yesterday.has(right.recordId)) - Number(yesterday.has(left.recordId))
        || left.recordId.localeCompare(right.recordId));
    const selected = ranked.filter(item => issuable.has(item.recordId)).slice(0, intended);
    const cooling = candidates
        .filter(item => !item.eligible && item.cooldownEndsAt)
        .sort((left, right) => Date.parse(left.cooldownEndsAt) - Date.parse(right.cooldownEndsAt));
    const stillCooling = intended - cooldownReady.length;
    return {
        intended,
        cooldownReadyCount: cooldownReady.length,
        issuableCount: ranked.filter(item => issuable.has(item.recordId)).length,
        selectedRecordIds: selected.map(item => item.recordId),
        rankedRecordIds: ranked.map(item => item.recordId),
        cooldownShort: intended > 0 && cooldownReady.length < intended,
        supplyShort: intended > 0 && cooldownReady.length >= intended && selected.length < intended,
        cooldownEndsAt: stillCooling > 0 ? cooling[stillCooling - 1]?.cooldownEndsAt || null : null,
    };
}

function pendingNextDayRetests(candidates, assessmentRecords, displayEvents, now) {
    const yesterday = learningDay(now - 24 * 60 * 60 * 1000);
    const today = learningDay(now);
    const previous = new Map();
    const currentAnswers = [];
    const addPrevious = (id, stem) => {
        if (!previous.has(id)) previous.set(id, new Set());
        previous.get(id).add(normalizeMasteryStem(stem));
    };
    for (const event of displayEvents) {
        const time = toMillis(event.displayedAt);
        if (event.countsForCooldown && time && learningDay(time) === yesterday) addPrevious(event.meaningId, event.stem);
    }
    for (const record of assessmentRecords.filter(isSubmittedFormalQuiz)) {
        const time = assessmentTimestamp(record);
        if (!time || time > now) continue;
        const day = learningDay(time);
        const id = fieldText(record.fields.record_id).trim();
        const stem = record.fields.context || record.fields.question_text;
        if (day === yesterday) addPrevious(id, stem);
        if (day === today) currentAnswers.push({ id, stem: normalizeMasteryStem(stem) });
    }
    // A submission that crossed midnight on the original stem is still yesterday's attempt.
    const completed = new Set(currentAnswers.filter(({ id, stem }) => stem && !previous.get(id)?.has(stem)).map(({ id }) => id));
    const priority = formalAnswerPriority(assessmentRecords);
    return candidates.filter(item => previous.has(item.recordId) && !completed.has(item.recordId))
        .sort((left, right) => priority(left.recordId) - priority(right.recordId)
            || left.lastDisplayedAt - right.lastDisplayedAt
            || left.recordId.localeCompare(right.recordId));
}

async function getChallengeCandidatesWithDataSource({ username, dataSource, now = Date.now(), mode = 'real' }) {
    const userPromise = dataSource.getUserByUsername
        ? Promise.resolve(dataSource.getUserByUsername(username))
        : Promise.resolve(null);
    const sharedUserOption = { user: userPromise };
    const [user, words, assessments, displays] = await Promise.all([
        userPromise,
        dataSource.getQuizWordsForUser
            ? dataSource.getQuizWordsForUser(username, undefined, sharedUserOption)
            : dataSource.getWordsForUser(username),
        dataSource.getQuizAssessmentsForUser
            ? dataSource.getQuizAssessmentsForUser(username, sharedUserOption)
            : dataSource.getAssessmentsForUser(username),
        dataSource.getFormalDisplayEventsForUser?.(username, sharedUserOption) || [],
    ]);
    const canonicalUsername = user?.username || username;
    const sourceIds = buildWordSourceIdMap(words);
    const canonicalIds = new Map(words.map(w => [sourceRecordId(w), String(w.id)]));
    const assessmentRecords = assessments.map(a => toFeishuAssessmentRecord(a, { username: canonicalUsername, sourceRecordIdByWordId: sourceIds }));
    const displayEvents = displays.map(d => normalizeFormalDisplayEvent(d, { username: canonicalUsername, sourceRecordIdByWordId: sourceIds }));
    const candidateRecords = buildChallengeCandidates({
        wordRecords: words.map(w => toFeishuWordRecord(w, { username: canonicalUsername })),
        assessmentRecords, displayEvents,
        userId: canonicalUsername, now, ...(mode === 'practice' ? { minAgeMs: 0 } : {}),
    });
    const candidates = candidateRecords.map(({recordId, ...candidate}) => ({ ...candidate, meaningId: canonicalIds.get(recordId) }));
    const level = normalizeOptionalLevel(user?.learning_level);
    let retest = null;
    if (mode === 'real' && level && typeof dataSource.getQuestionCache === 'function') {
        const recentQuestionTextsByWord = mergeQuestionTextHistory(
            buildRecentQuestionTextsByWord(assessmentRecords, { userId: canonicalUsername, now }),
            buildActiveDisplayStemsByMeaning(displayEvents, { userId: canonicalUsername, now })
        );
        const cacheRows = (await dataSource.getQuestionCache(canonicalUsername, level, 'primary', { user, words }))
            .map(row => toFeishuCacheRow(row, { username: canonicalUsername }));
        const eligibleIds = candidateRecords.filter(item => item.eligible).map(item => item.recordId);
        const issuable = selectCachedQuestionsForWordQueue({
            cacheRows, queue: eligibleIds, userId: canonicalUsername, level, now, requireReadyPair: true,
            limit: Math.max(eligibleIds.length, 1), recentQuestionTextsByWord,
        });
        const plan = planSystemFormalRound({
            candidates: candidateRecords, assessmentRecords, displayEvents,
            issuableRecordIds: issuable.map(question => question.record_id), now,
        });
        retest = {
            requiredCount: plan.intended,
            availableCount: plan.cooldownReadyCount,
            readyCount: Math.min(plan.issuableCount, plan.intended),
            cooldownEndsAt: plan.cooldownEndsAt,
        };
    }
    return { candidates, availableCount: candidates.filter(w => w.eligible).length, serverTime: new Date(now).toISOString(), retest };
}

function chooseChallengeQueue({ selection, candidates, wordRows, limit, readyRecordIds = new Set(), assessmentRecords }) {
    if (!selection || !['random', 'custom'].includes(selection.mode) || !Array.isArray(selection.meaningIds)
        || selection.meaningIds.length > limit || selection.meaningIds.some(id => typeof id !== 'string' || !id.trim())
        || new Set(selection.meaningIds).size !== selection.meaningIds.length
        || (selection.mode === 'random' && selection.meaningIds.length)) throw new Error('CHALLENGE_SELECTION_INVALID');
    const ids = new Map(wordRows.map(row => [String(row.id), sourceRecordId(row)]));
    if (selection.meaningIds.some(id => !ids.has(id))) throw new Error('CHALLENGE_SELECTION_INVALID');
    const eligible = new Set(candidates.filter(w => w.eligible).map(w => w.recordId));
    const selected = selection.meaningIds.map(id => ids.get(id));
    if (selected.some(id => !eligible.has(id))) throw new Error('CHALLENGE_SELECTION_CHANGED');
    const remaining = [...eligible].filter(id => !selected.includes(id));
    for (let i = remaining.length - 1; i > 0; i--) {
        const j = crypto.randomInt(i + 1);
        [remaining[i], remaining[j]] = [remaining[j], remaining[i]];
    }
    const wrongPriority = formalAnswerPriority(assessmentRecords);
    const priorities = new Map(candidates.map(candidate => [candidate.recordId,
        candidate.lastDisplayedAt ? wrongPriority(candidate.recordId) : 3]));
    remaining.sort((left,right) => Number(readyRecordIds.has(right))-Number(readyRecordIds.has(left))
        || (selection.mode === 'random' ? priorities.get(left)-priorities.get(right) : 0));
    return [...selected, ...remaining].slice(0, limit);
}

async function generateQuizWithDataSource({
    username,
    level,
    roundType = 'primary',
    limit = 10,
    now = Date.now(),
    minAgeMs = 0,
    dataSource,
    mode = 'real',
    selection = null,
    createId = () => crypto.randomUUID().split('-')[0],
}) {
    if (!dataSource) throw new Error('DATA_SOURCE_REQUIRED');
    if (!username) throw new Error('USERNAME_REQUIRED');
    if (!level) throw new Error('LEVEL_REQUIRED');
    if (selection?.mode === 'custom') mode = 'practice';
    if (selection?.mode === 'random') mode = 'real';
    if (mode === 'practice' && selection?.mode !== 'custom') throw new Error('CHALLENGE_SELECTION_INVALID');
    const effectiveLevel = normalizeLevel(level);
    const effectiveMinAgeMs = mode === 'real' ? WORD_QUIZ_COOLDOWN_MS : minAgeMs;

    const user = dataSource.getUserByUsername
        ? await dataSource.getUserByUsername(username)
        : null;
    const canonicalUsername = user?.username || username;
    const sharedUserOption = user ? { user } : undefined;
    const wordsPromise = dataSource.getQuizWordsForUser
        ? dataSource.getQuizWordsForUser(username, undefined, sharedUserOption)
        : dataSource.getWordsForUser(username);

    const [wordRows, assessmentRows, cacheRows, displayRows] = await Promise.all([
        wordsPromise,
        dataSource.getQuizAssessmentsForUser
            ? dataSource.getQuizAssessmentsForUser(username, sharedUserOption)
            : dataSource.getAssessmentsForUser(username),
        dataSource.getQuestionCache(username, effectiveLevel, roundType, {
            ...(sharedUserOption || {}),
            words: wordsPromise,
        }),
        typeof dataSource.getFormalDisplayEventsForUser === 'function'
            ? dataSource.getFormalDisplayEventsForUser(username, sharedUserOption)
            : Promise.resolve([]),
    ]);

    const selectableWordRows = filterSelectableWordRows(wordRows);
    const sourceRecordIdByWordId = buildWordSourceIdMap(wordRows);
    const wordRecords = selectableWordRows.map((row) => toFeishuWordRecord(row, { username: canonicalUsername }));
    const assessmentRecords = assessmentRows.map((row) =>
        toFeishuAssessmentRecord(row, { username: canonicalUsername, sourceRecordIdByWordId })
    );
    const displayEvents = displayRows.map(row => normalizeFormalDisplayEvent(row, {
        username: canonicalUsername,
        sourceRecordIdByWordId,
    }));
    const questionCacheRows = cacheRows.map((row) => toFeishuCacheRow(row, { username: canonicalUsername }));
    const wordRowsBySourceId = new Map(wordRows.map(row => [sourceRecordIdByWordId.get(String(row.id || '').trim()) || String(row.feishu_record_id || row.id || '').trim(), row]));

    const challengeCandidates = selection || mode === 'real'
        ? buildChallengeCandidates({ wordRecords, assessmentRecords, displayEvents, userId: canonicalUsername, now,
            ...(mode === 'practice' ? {minAgeMs: 0} : {}) }) : null;
    const recentQuestionTextsByWord = mode === 'practice' ? new Map() : mergeQuestionTextHistory(
        buildRecentQuestionTextsByWord(assessmentRecords, { userId: canonicalUsername, now }),
        buildActiveDisplayStemsByMeaning(displayEvents, { userId: canonicalUsername, now })
    );
    const systemRandom = selection?.mode === 'random';
    let formalPlan = null;
    if (systemRandom) {
        const eligibleIds = challengeCandidates.filter(item => item.eligible).map(item => item.recordId);
        const issuable = selectCachedQuestionsForWordQueue({
            cacheRows: questionCacheRows,
            queue: eligibleIds,
            userId: canonicalUsername,
            level: effectiveLevel,
            roundType,
            requireReadyPair: true,
            limit: Math.max(eligibleIds.length, 1),
            recentQuestionTextsByWord,
            now,
        });
        formalPlan = planSystemFormalRound({
            candidates: challengeCandidates,
            assessmentRecords,
            displayEvents,
            issuableRecordIds: issuable.map(question => question.record_id),
            now,
            limit,
        });
        if (!formalPlan.intended) return { code: 'CHALLENGE_NO_ELIGIBLE_WORDS', questions: [], requiredCount: 0 };
        if (formalPlan.cooldownShort) {
            return {
                code: 'CHALLENGE_COOLDOWN', questions: [],
                requiredCount: formalPlan.intended, availableCount: formalPlan.cooldownReadyCount,
                cooldownEndsAt: formalPlan.cooldownEndsAt,
            };
        }
        if (formalPlan.supplyShort) {
            const meaningId = recordId => String(wordRowsBySourceId.get(recordId)?.id || '');
            const issuableSet = new Set(formalPlan.selectedRecordIds);
            const holesNeeded = formalPlan.intended - formalPlan.selectedRecordIds.length;
            const missingRecordIds = formalPlan.rankedRecordIds
                .filter(id => !issuableSet.has(id))
                .slice(0, holesNeeded);
            const roundSet = new Set([...formalPlan.selectedRecordIds, ...missingRecordIds]);
            const selectedIds = formalPlan.rankedRecordIds.filter(id => roundSet.has(id)).map(meaningId);
            const missingIds = missingRecordIds.map(meaningId);
            const supply = missingIds.length ? await dataSource.ensureQuizQuestionSupply?.(username, missingIds) : null;
            const states = new Map((supply?.words || []).map(word => [word.meaningId, word]));
            const missingWords = missingIds.map(id => {
                const status = states.get(id);
                return {
                    meaningId: id,
                    word: wordRows.find(word => String(word.id) === id)?.word || '',
                    state: ['queued', 'generating', 'retry_wait', 'unavailable'].includes(status?.state) ? status.state : 'queued',
                    retryAt: typeof status?.retryAt === 'string' && Number.isFinite(Date.parse(status.retryAt)) ? status.retryAt : null,
                };
            });
            return {
                pending: true, code: 'CHALLENGE_PREPARING', meaningIds: selectedIds,
                requiredCount: formalPlan.intended, readyCount: formalPlan.selectedRecordIds.length,
                missingWords, questions: [], source: 'question_cache',
            };
        }
    }
    const retestBatch = !systemRandom && mode === 'real'
        ? pendingNextDayRetests(challengeCandidates, assessmentRecords, displayEvents, now).slice(0, limit)
        : [];
    const readyRecordIds = selection && !formalPlan && !retestBatch.length ? new Set(selectCachedQuestionsForWordQueue({
        cacheRows: questionCacheRows, queue: challengeCandidates.filter(w=>w.eligible).map(w=>w.recordId),
        userId: canonicalUsername, level: effectiveLevel, roundType, requireReadyPair:mode !== 'practice',
        limit: challengeCandidates.length, recentQuestionTextsByWord, now,
    }).map(question=>question.record_id)) : new Set();
    const queue = formalPlan ? formalPlan.selectedRecordIds
        : retestBatch.length ? retestBatch.map(item => item.recordId)
        : selection ? chooseChallengeQueue({ selection, wordRows, limit,
        candidates: challengeCandidates, readyRecordIds, assessmentRecords
    }) : buildQuizWordQueue({
        wordRecords,
        cacheRows: questionCacheRows,
        assessmentRecords,
        displayEvents,
        userId: canonicalUsername,
        level: effectiveLevel,
        limit: wordRecords.length || limit,
        now,
        minAgeMs: effectiveMinAgeMs,
    });

    if (formalPlan) limit = formalPlan.selectedRecordIds.length;
    else if (retestBatch.length) limit = retestBatch.length;
    else if (selection) limit = Math.min(limit, challengeCandidates.length);
    if (selection && !limit) return { code: 'CHALLENGE_NO_ELIGIBLE_WORDS', questions: [], requiredCount: 0 };
    if (selection && !formalPlan && queue.length < limit) return {
        code: 'CHALLENGE_COOLDOWN', questions: [], requiredCount: limit, availableCount: queue.length,
    };

    const questions = selectCachedQuestionsForWordQueue({
        cacheRows: questionCacheRows,
        queue,
        userId: canonicalUsername,
        level: effectiveLevel,
        roundType,
        requireReadyPair: mode !== 'practice',
        limit,
        recentQuestionTextsByWord,
        now,
    }).map((question) => ({
        ...question,
        source: 'question_cache',
        correctAnswer: question.answer,
        ...(selection || systemRandom || retestBatch.length ? { challengeSize: limit } : {}),
        selectedSenseFlow: hasSelectedSenseFlowFlag(wordRowsBySourceId.get(String(question.record_id || question.wordRecordId || '').trim())),
    }));

    const testId = createAssessmentId(mode, createId);

    const diagnostics = {
        dataSource: dataSource.name || 'custom',
        user: canonicalUsername,
        level: effectiveLevel,
        roundType,
        wordCount: wordRows.length,
        selectableWordCount: wordRecords.length,
        assessmentCount: assessmentRecords.length,
        readyCacheCount: questionCacheRows.length,
        queueCount: queue.length,
        returnedQuestionCount: questions.length,
        excludedMasteredStatusCount: wordRows.length - selectableWordRows.length,
    };

    const retestCooling = retestBatch.filter(item => !item.eligible);
    if (questions.length < limit || retestCooling.length) {
        if (mode !== 'test') {
            if (selection || retestBatch.length) {
                const selectedIds = queue.map(id => String(wordRowsBySourceId.get(id)?.id));
                const readyIds = new Set(questions.map(q => String(q.meaningId || '')));
                const missingIds = selectedIds.filter(id => !readyIds.has(id));
                const supply = missingIds.length ? await dataSource.ensureQuizQuestionSupply?.(username, missingIds) : null;
                if (retestCooling.length) return {
                    code: 'CHALLENGE_COOLDOWN', retest: true, questions: [], requiredCount: limit,
                    availableCount: limit - retestCooling.length,
                    cooldownEndsAt: retestCooling.map(item => item.cooldownEndsAt).filter(Boolean).sort().at(-1) || null,
                };
                const states = new Map((supply?.words || []).map(word => [word.meaningId, word]));
                const missingWords = missingIds.map(meaningId => {
                    const status = states.get(meaningId);
                    return { meaningId, word: wordRows.find(word => String(word.id) === meaningId)?.word || '',
                        state: ['queued', 'generating', 'retry_wait', 'unavailable'].includes(status?.state) ? status.state : 'queued',
                        retryAt: typeof status?.retryAt === 'string' && Number.isFinite(Date.parse(status.retryAt)) ? status.retryAt : null };
                });
                return { pending: true, code: 'CHALLENGE_PREPARING', meaningIds: selectedIds, retest: Boolean(retestBatch.length),
                    requiredCount: limit, readyCount: questions.length, missingWords, questions: [], source: 'question_cache' };
            }
            const code = queue.length < limit ? 'QUESTION_POOL_EXHAUSTED' : 'QUESTION_CACHE_NOT_READY';
            return {
                error: code === 'QUESTION_POOL_EXHAUSTED'
                    ? 'Question pool exhausted for this level.'
                    : 'Question cache is still preparing.',
                code,
                source: 'question_cache',
                level: effectiveLevel,
                partialFormalChallenge: false,
                diagnostics: {
                    ...diagnostics,
                    source: 'question_cache',
                    state: code === 'QUESTION_POOL_EXHAUSTED' ? 'exhausted' : 'building',
                    readyCount: questions.length,
                    eligibleReadyMeanings: questions.length,
                    remainingCount: limit - questions.length,
                    requiredCount: limit,
                    fallbackUsed: false,
                    fallbackQuestionCount: 0,
                    finalQuestionCount: 0,
                },
                readyCount: questions.length,
                requiredCount: limit,
                questions: [],
            };
        }

        const fallbackQueue = [...new Set([
            ...queue,
            ...wordRecords
                .filter(record => {
                    const status = fieldText(record.fields?.Status).trim().toLowerCase();
                    const recordLevel = fieldText(record.fields?.Level).trim();
                    return status !== 'mastered' && (!recordLevel || recordLevel === effectiveLevel);
                })
                .map(record => record.record_id),
        ].filter(Boolean))];
        const fallbackRecordsById = new Map(wordRecords.map(record => [String(record.record_id || '').trim(), record]));
        const translationTargets = [...new Set(fallbackQueue
            .map(recordId => fallbackRecordsById.get(String(recordId || '').trim()))
            .filter(record => record && !conciseFallbackMeaning(fieldText(record.fields?.CN_Meaning)))
            .map(record => fieldText(record.fields?.Word).trim().toLowerCase())
            .filter(Boolean))];
        const meaningOverrides = typeof dataSource.translateWords === 'function' && translationTargets.length
            ? await dataSource.translateWords(translationTargets).catch(() => ({}))
            : {};
        const fallbackDiagnostics = {};
        const fallbackQuestions = await buildMeaningFallbackQuestions({
            wordRecords,
            queue: fallbackQueue,
            existingQuestions: questions,
            limit,
            testId,
            level: effectiveLevel,
            diagnostics: fallbackDiagnostics,
            meaningOverrides,
        });
        const combinedQuestions = [...questions, ...fallbackQuestions].slice(0, limit);
        if (combinedQuestions.length >= limit) {
            return {
                testId,
                mode,
                source: questions.length ? 'question_cache_with_fallback' : 'live_fallback',
                level: effectiveLevel,
                diagnostics: {
                    ...diagnostics,
                    fallbackUsed: true,
                    fallbackQuestionCount: fallbackQuestions.length,
                    fallbackDiagnostics,
                    finalQuestionCount: combinedQuestions.length,
                },
                questions: combinedQuestions,
            };
        }
        if (combinedQuestions.length > 0) {
            return {
                testId,
                mode,
                source: questions.length ? 'question_cache_with_fallback' : 'live_fallback',
                warning: 'Only ' + combinedQuestions.length + ' questions were ready; the question cache is still preparing.',
                diagnostics: {
                    ...diagnostics,
                    fallbackUsed: fallbackQuestions.length > 0,
                    fallbackQuestionCount: fallbackQuestions.length,
                    fallbackDiagnostics,
                    finalQuestionCount: combinedQuestions.length,
                },
                questions: combinedQuestions,
            };
        }
        return {
            error: queue.length < limit
                ? 'Question pool exhausted for this level.'
                : 'Question cache is still preparing.',
            code: queue.length < limit ? 'QUESTION_POOL_EXHAUSTED' : 'QUESTION_CACHE_NOT_READY',
            source: 'question_cache',
            level: effectiveLevel,
            diagnostics: {
                ...diagnostics,
                fallbackUsed: false,
                fallbackQuestionCount: 0,
                fallbackDiagnostics,
                fallbackDiagnostics,
                finalQuestionCount: 0,
            },
            readyCount: 0,
            requiredCount: limit,
            questions: [],
        };
    }

    let nextSupplyMeaningIds;
    if (selection || mode === 'real') {
        const nextHistory = mergeQuestionTextHistory(
            buildRecentQuestionTextsByWord(assessmentRecords, { userId: canonicalUsername, now }),
            buildActiveDisplayStemsByMeaning(displayEvents, { userId: canonicalUsername, now })
        );
        for (const question of questions) {
            const id = question.record_id || question.wordRecordId;
            const stems = new Set(nextHistory.get(id) || []);
            stems.add(question.context);
            nextHistory.set(id, stems);
        }
        const nextReady = new Set(selectCachedQuestionsForWordQueue({
            cacheRows: questionCacheRows, queue, userId: canonicalUsername, level: effectiveLevel,
            roundType, requireReadyPair: true, limit,
            now: mode === 'real' ? now + effectiveMinAgeMs : now, recentQuestionTextsByWord: nextHistory,
        }).map(q => q.meaningId));
        nextSupplyMeaningIds = questions.filter(q => !nextReady.has(q.meaningId)).map(q => q.meaningId);
    }
    return {
        testId,
        mode,
        source: 'question_cache',
        ...(nextSupplyMeaningIds ? { nextSupplyMeaningIds } : {}),
        ...(retestBatch.length ? { retest: true } : {}),
        level: effectiveLevel,
        partialFormalChallenge: mode !== 'test' ? questions.length < 10 : undefined,
        readyCount: mode !== 'test' ? questions.length : undefined,
        requiredCount: mode !== 'test' ? limit : undefined,
        diagnostics: mode !== 'test'
            ? {
                ...diagnostics,
                source: 'question_cache',
                fallbackUsed: false,
                fallbackQuestionCount: 0,
                finalQuestionCount: questions.length,
                readyCount: questions.length,
                requiredCount: limit,
            }
            : diagnostics,
        questions,
    };
}

async function submitQuizWithDataSource({
    username,
    testId,
    answers,
    questions,
    dataSource,
    now = Date.now,
    existingAssessments = [],
}) {
    if (!dataSource) throw new Error('DATA_SOURCE_REQUIRED');
    if (!username) throw new Error('USERNAME_REQUIRED');
    if (!testId) throw new Error('TEST_ID_REQUIRED');
    if (!Array.isArray(questions) || questions.length === 0) throw new Error('QUESTIONS_REQUIRED');
    if (!Array.isArray(answers) || answers.length !== questions.length) throw new Error('ANSWERS_COUNT_MISMATCH');
    if (isRealAssessment(testId)) assertFormalQuizQuestions(questions);

    const normalizedAnswers = answers.map(answer => {
        const normalized = normalizeSubmittedAnswer(answer);
        if (!Number.isInteger(normalized.option) || normalized.option < 0 || normalized.option > 3) {
            throw new Error('ANSWER_OPTION_INVALID');
        }
        return normalized;
    });

    let correct = 0;
    const results = [];
    const insertedAssessments = [];
    const pendingSubmissions = [];
    let replacementRequired = false;
    const existingBySourceRecordId = new Map(
        (existingAssessments || [])
            .filter(row => row?.submitted_answer !== null && row?.submitted_answer !== undefined && row?.is_correct)
            .map(row => [String(row.source_word_record_id || '').trim(), row])
            .filter(([recordId]) => recordId)
    );
    const shouldUpdateMastery = isRealAssessment(testId) && typeof dataSource.updateWordMastery === 'function';
    let wordRows = [];
    let baseAssessmentRows = [];
    let sourceRecordIdByWordId = new Map();
    let wordRowsByRecordId = new Map();
    let masterySnapshot = null;
    let masteryFeedback = emptyFeedback();
    if (shouldUpdateMastery) {
        const readWords = dataSource.getQuizWordsForUser || dataSource.getWordsForUser;
        wordRows = readWords ? await readWords.call(dataSource, username) : [];
        const sourceWordRecordIds = [...new Set(questions
            .map(question => String(question.record_id || question.wordRecordId || '').trim())
            .filter(Boolean))];
        baseAssessmentRows = typeof dataSource.getMasteryAssessmentsForWords === 'function'
            ? await dataSource.getMasteryAssessmentsForWords(username, sourceWordRecordIds)
            : await dataSource.getAssessmentsForUser(username);
        sourceRecordIdByWordId = buildWordSourceIdMap(wordRows);
        wordRowsByRecordId = new Map(wordRows.map(row => [sourceRecordIdByWordId.get(String(row.id || '').trim()) || String(row.feishu_record_id || row.id || '').trim(), row]));
        if (typeof dataSource.ensureQuizSubmissionMastery === 'function') {
            masterySnapshot = await dataSource.ensureQuizSubmissionMastery(username, testId,
                existingAssessments.length ? undefined : buildSubmissionMasteryBaseline(wordRows, questions));
        }
    }

    for (let index = 0; index < questions.length; index++) {
        const question = questions[index];
        const submitted = normalizedAnswers[index];
        const yourAnswer = ANSWER_LETTERS[submitted.option];
        const correctAnswer = String(question.correctAnswer || question.answer || '').trim();
        const availableAnswerLetters = new Set((Array.isArray(question.options) ? question.options : [])
            .map(option => String(option || '').trim().toUpperCase().match(/^([A-D])(?:[.)]|\s|$)/)?.[1])
            .filter(Boolean));
        const validAnswers = [correctAnswer,
            ...(Array.isArray(question.acceptableAnswers) ? question.acceptableAnswers : Array.isArray(question.validAnswers) ? question.validAnswers : []),
            ...getAmbiguousFillInAnswerLetters(question)]
            .map(value => String(value || '').trim().toUpperCase())
            .filter(value => value && availableAnswerLetters.has(value));
        const sourceWordRecordId = String(question.record_id || question.wordRecordId || '').trim();
        const meaningId = String(question.meaningId || question.meaning_id || '').trim();
        if (validAnswers.length === 0) {
            replacementRequired = true;
            if (isRealAssessment(testId)
                && typeof dataSource.invalidateFormalQuizQuestion === 'function'
                && String(question.challengeQuestionId || question.challenge_question_id || question.id || '').trim()) {
                await dataSource.invalidateFormalQuizQuestion({
                    username,
                    testId,
                    challengeQuestionId: question.challengeQuestionId || question.challenge_question_id || question.id,
                    reason: 'NO_VALID_ANSWER',
                });
            }
            results.push({
                q: index + 1,
                meaningId,
                word: String(question.word || '').toLowerCase(),
                recordId: sourceWordRecordId,
                your: yourAnswer,
                answer: '',
                correct: false,
                counted: false,
                invalid: true,
                replacementRequired: true,
                confidence: submitted.confidence,
                type: question.type || question.question_type,
                question: String(question.context || question.questionText || '').trim(),
                options: Array.isArray(question.options) ? question.options : [],
                answer: correctAnswer,
                translation: String(question.contextCN || question.context_cn || question.contextTranslation || '').trim(),
                optionMeanings: Array.isArray(question.optionMeanings) ? question.optionMeanings : [],
                teachingAnalysis: question.teachingAnalysis || null,
            });
            continue;
        }
        const existing = existingBySourceRecordId.get(sourceWordRecordId);
        if (existing) {
            const existingAnswer = String(existing.submitted_answer || '').split('|')[0].trim().toUpperCase();
            const existingCorrect = isCorrectAssessmentValue(existing.is_correct);
            if (existingCorrect) correct++;
            results.push({
                q: index + 1,
                meaningId,
                word: String(question.word || '').toLowerCase(),
                recordId: sourceWordRecordId,
                your: existingAnswer,
                answer: correctAnswer,
                correct: existingCorrect,
                confidence: existing.answer_confidence || String(existing.submitted_answer || '').split('|')[1] || '',
                type: question.type || question.question_type,
                question: String(question.context || question.questionText || '').trim(),
                options: Array.isArray(question.options) ? question.options : [],
                answer: correctAnswer,
                translation: String(question.contextCN || question.context_cn || question.contextTranslation || '').trim(),
                optionMeanings: Array.isArray(question.optionMeanings) ? question.optionMeanings : [],
                teachingAnalysis: question.teachingAnalysis || null,
            });
            continue;
        }

        const isCorrect = validAnswers.includes(yourAnswer);
        if (isCorrect) correct++;
        const input = {
            username,
            word: question.word,
            sourceWordRecordId,
            testId,
            questionType: question.type || question.question_type,
            correctness: isCorrect ? 'correct' : 'wrong',
            yourAnswer,
            confidence: submitted.confidence,
            source: question.source || (question.cacheRecordId ? 'question_cache' : 'live_fallback'),
            cacheQuestionId: question.cacheRecordId || question.cache_question_id || '',
            recordTime: Number(now()) + index,
            level: question.level,
            questionText: question.context || question.questionText || '',
            options: question.options || [],
            correctAnswer,
            contextZh: question.contextCN || question.context_cn || question.contextTranslation || '',
            optionMeanings: Array.isArray(question.optionMeanings) ? question.optionMeanings : [],
                teachingAnalysis: question.teachingAnalysis || null,
            assessmentKind: getAssessmentMode(testId) === 'practice' ? 'practice' : getSelectedSenseContextStage(
                wordRowsByRecordId.get(sourceWordRecordId),
                baseAssessmentRows.filter(row => String(row.source_word_record_id || '').trim() === sourceWordRecordId)
            ) || undefined,
        };
        pendingSubmissions.push({ question, sourceWordRecordId, isCorrect, input });
        results.push({
            q: index + 1,
            meaningId,
            word: String(question.word || '').toLowerCase(),
            recordId: sourceWordRecordId,
            your: yourAnswer,
            answer: correctAnswer,
            correct: isCorrect,
            confidence: submitted.confidence,
            type: question.type || question.question_type,
            question: String(question.context || question.questionText || '').trim(),
            options: Array.isArray(question.options) ? question.options : [],
            answer: correctAnswer,
            translation: String(question.contextCN || question.context_cn || question.contextTranslation || '').trim(),
            optionMeanings: Array.isArray(question.optionMeanings) ? question.optionMeanings : [],
                teachingAnalysis: question.teachingAnalysis || null,
        });
    }

    if (pendingSubmissions.length) {
        const inputs = pendingSubmissions.map(item => item.input);
        const inserted = typeof dataSource.submitAssessments === 'function'
            ? await dataSource.submitAssessments(inputs)
            : await Promise.all(inputs.map(input => dataSource.submitAssessment(input)));
        insertedAssessments.push(...(inserted || []));
    }

    if (shouldUpdateMastery) {
        const assessmentRows = [...baseAssessmentRows, ...insertedAssessments];
        const assessmentRecords = assessmentRows.map(row =>
            toFeishuAssessmentRecord(row, { username, sourceRecordIdByWordId })
        );
        const updates = pendingSubmissions.filter(item => item.sourceWordRecordId);
        async function updateMastery({ question, sourceWordRecordId, isCorrect }) {
            const meaningRecords = assessmentRecords.filter(record =>
                String(record.fields?.record_id || '').trim() === sourceWordRecordId
            );
            const evaluation = evaluateMeaning(meaningRecords, value =>
                isCorrectAssessmentValue(value)
            );
            const fallbackStage = isCorrect ? 'consolidating' : 'recognized';
            const nextStatus = masteryStageToStatus(evaluation.stage || fallbackStage);
            const userId = wordRowsByRecordId.get(sourceWordRecordId)?.user_id || wordRows[0]?.user_id || '';
            await dataSource.updateWordMastery(username, question.word, nextStatus, {
                sourceWordRecordId,
                ...(userId ? { userId } : {}),
            });
        }
        // Legacy references may resolve to the same row. Only overlap known, distinct meanings.
        const ids = updates.map(item => wordRowsByRecordId.get(item.sourceWordRecordId)?.id);
        const batchSize = ids.every(Boolean) && new Set(ids).size === ids.length ? 4 : 1;
        for (let start = 0; start < updates.length; start += batchSize) {
            const settled = await Promise.allSettled(updates.slice(start, start + batchSize).map(updateMastery));
            const failed = settled.find(write => write.status === 'rejected');
            if (failed) throw failed.reason;
        }
        if (masterySnapshot && !replacementRequired && typeof dataSource.saveQuizSubmissionMasteryResult === 'function') {
            masteryFeedback = masterySnapshot.result || deriveSubmissionMasteryFeedback(testId, masterySnapshot.baseline, assessmentRecords);
            masteryFeedback = await dataSource.saveQuizSubmissionMasteryResult(username, testId, masteryFeedback);
        }
    }

    await Promise.all(pendingSubmissions
        .filter(({ question }) => question.cacheRecordId && typeof dataSource.incrementCacheUsedCount === 'function')
        .map(({ question }) => dataSource.incrementCacheUsedCount(question.cacheRecordId)));

    return buildSubmitResult({ testId, results, correct, replacementRequired, masteryFeedback });
}
module.exports = {
    getChallengeCandidatesWithDataSource,
    generateQuizWithDataSource,
    submitQuizWithDataSource,
    toFeishuWordRecord,
    toFeishuAssessmentRecord,
    normalizeFormalDisplayEvent,
    toFeishuCacheRow,
};


