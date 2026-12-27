const test = require('node:test');
const assert = require('node:assert/strict');

const {
    normalizeArticleContext,
    hasBareIndefiniteArticleBeforeBlank,
    normalizeQuizArticleContexts,
} = require('../article-context');

test('normalizes an indefinite article before a quiz blank', () => {
    assert.equal(
        normalizeArticleContext('There has been a _____ increase.').text,
        'There has been a(n) _____ increase.'
    );
    assert.equal(
        normalizeArticleContext('It was an _____ opportunity.').text,
        'It was a(n) _____ opportunity.'
    );
    assert.equal(
        normalizeArticleContext('We visited an _____ temple.').text,
        'We visited a(n) _____ temple.'
    );
});

test('preserves capitalization for sentence-initial articles before a blank', () => {
    assert.equal(
        normalizeArticleContext('A _____ student arrived early.').text,
        'A(n) _____ student arrived early.'
    );
    assert.equal(
        normalizeArticleContext('An _____ temple stood on the hill.').text,
        'A(n) _____ temple stood on the hill.'
    );
    assert.equal(
        normalizeArticleContext('Look closely. An _____ owl is flying.').text,
        'Look closely. A(n) _____ owl is flying.'
    );
});

test('normalizes variable blank underscore lengths and is idempotent', () => {
    assert.equal(
        normalizeArticleContext('We visited an ___ temple.').text,
        'We visited a(n) ___ temple.'
    );
    assert.equal(
        normalizeArticleContext('We visited a _______ temple.').text,
        'We visited a(n) _______ temple.'
    );
    assert.equal(
        normalizeArticleContext('We visited a(n) _____ temple.').normalized,
        false
    );
    assert.equal(
        normalizeArticleContext('A(n) _____ temple stood there.').normalized,
        false
    );
});

test('detects bare indefinite articles directly before a blank', () => {
    assert.equal(hasBareIndefiniteArticleBeforeBlank('We visited an _____ temple.'), true);
    assert.equal(hasBareIndefiniteArticleBeforeBlank('A _____ temple stood there.'), true);
    assert.equal(hasBareIndefiniteArticleBeforeBlank('We visited a(n) _____ temple.'), false);
    assert.equal(hasBareIndefiniteArticleBeforeBlank('A student saw the _____.'), false);
});

test('leaves unrelated articles unchanged', () => {
    assert.equal(
        normalizeArticleContext('A student saw the _____.').text,
        'A student saw the _____.'
    );
    assert.equal(
        normalizeArticleContext('She wants an apple.').text,
        'She wants an apple.'
    );
});

test('normalizes final type-one contexts after any difficulty rewrite', () => {
    const questions = [
        { type: 1, context: 'There has been a _____ increase.' },
        { type: 2, context: 'a _____ increase' },
    ];

    normalizeQuizArticleContexts(questions);

    assert.equal(questions[0].context, 'There has been a(n) _____ increase.');
    assert.equal(questions[0].articleNormalized, true);
    assert.equal(questions[1].context, 'a _____ increase');
});
