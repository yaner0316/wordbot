const BARE_INDEFINITE_ARTICLE_BEFORE_BLANK = /\b(?:a|an)\s+(?=_{3,})/gi;

function normalizeArticleContext(context) {
    if (!context) return { text: context, normalized: false };
    const text = String(context).replace(BARE_INDEFINITE_ARTICLE_BEFORE_BLANK, match => {
        const isCapitalized = match.charAt(0) === 'A';
        const article = isCapitalized ? 'A(n)' : 'a(n)';
        const trailingWhitespace = match.slice(match.search(/\s/));
        return article + trailingWhitespace;
    });
    return {
        text,
        normalized: text !== context,
    };
}

function hasBareIndefiniteArticleBeforeBlank(context) {
    return /\b(?:a|an)\s+(?=_{3,})/i.test(String(context || ''));
}

function normalizeQuizArticleContexts(questions) {
    for (const question of questions) {
        if (question.type !== 1) continue;
        const normalized = normalizeArticleContext(question.context);
        question.context = normalized.text;
        if (normalized.normalized) question.articleNormalized = true;
    }
    return questions;
}

module.exports = {
    normalizeArticleContext,
    hasBareIndefiniteArticleBeforeBlank,
    normalizeQuizArticleContexts,
};
