import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import Chapter from '../models/Chapter.js';
import Question from '../models/Question.js';
import {
  buildChapterQuery,
  countQuestionsWithFallback,
  findQuestionsWithFallback,
  isSourceTextUsable,
  resolveBookCode,
} from '../utils/bookScope.js';

const originalChapterFindOne = Chapter.findOne;
const originalQuestionFind = Question.find;
const originalQuestionCountDocuments = Question.countDocuments;

afterEach(() => {
  Chapter.findOne = originalChapterFindOne;
  Question.find = originalQuestionFind;
  Question.countDocuments = originalQuestionCountDocuments;
});

test('book resolver defaults unknown boards to the NCERT book scope', () => {
  assert.equal(resolveBookCode('bseb'), 'ncert_default');
  assert.equal(resolveBookCode('cbse'), 'ncert_default');
  assert.equal(resolveBookCode('up_board'), 'ncert_default');
  assert.equal(resolveBookCode('unknown_board'), 'ncert_default');
  assert.equal(resolveBookCode(undefined), 'ncert_default');
});

test('Chapter query resolves the board and never includes stream', () => {
  const query = buildChapterQuery({
    boardCode: 'bseb',
    subjectCode: 'acc',
    classLevel: '12',
    chapterNumber: 8,
    medium: 'English',
    stream: 'commerce',
  });

  assert.deepEqual(query, {
    boardCode: 'ncert_default',
    subjectCode: 'acc',
    classLevel: '12',
    isActive: { $ne: false },
    chapterNumber: 8,
    medium: 'English',
  });
  assert.equal(Object.hasOwn(query, 'stream'), false);
});

test('question lookup skips book fallback when exam-scope questions exist', async () => {
  const filters = [];
  Question.find = (filter) => {
    filters.push(filter);
    return {
      lean: async () => [{ _id: 'question-1' }],
    };
  };

  const result = await findQuestionsWithFallback({
    boardCode: 'bseb',
    stream: 'commerce',
    subjectCode: 'acc',
  });

  assert.equal(result.length, 1);
  assert.equal(filters.length, 1);
  assert.deepEqual(filters[0], {
    boardCode: 'bseb',
    stream: 'commerce',
    subjectCode: 'acc',
  });
});

test('question lookup falls back only to book scope with an explicit null stream', async () => {
  const filters = [];
  Question.find = (filter) => {
    filters.push(filter);
    return {
      lean: async () => filters.length === 1 ? [] : [{ _id: 'book-question' }],
    };
  };

  const result = await findQuestionsWithFallback({
    boardCode: 'bseb',
    stream: 'commerce',
    subjectCode: 'acc',
  });

  assert.equal(result[0]._id, 'book-question');
  assert.equal(filters.length, 2);
  assert.equal(filters[1].boardCode, 'ncert_default');
  assert.equal(filters[1].stream, null);
});

test('question counts use the same explicit-null fallback scope', async () => {
  const filters = [];
  Question.countDocuments = async (filter) => {
    filters.push(filter);
    return filters.length === 1 ? 0 : 4;
  };

  assert.equal(await countQuestionsWithFallback({
    boardCode: 'bseb',
    stream: 'commerce',
    subjectCode: 'acc',
  }), 4);
  assert.equal(filters.length, 2);
  assert.deepEqual(filters[1], {
    boardCode: 'ncert_default',
    stream: null,
    subjectCode: 'acc',
  });
});

test('source text must contain at least 200 non-whitespace characters', () => {
  assert.equal(isSourceTextUsable(undefined), false);
  assert.equal(isSourceTextUsable(''), false);
  assert.equal(isSourceTextUsable('   '), false);
  assert.equal(isSourceTextUsable('x'.repeat(199)), false);
  assert.equal(isSourceTextUsable(` ${'x'.repeat(200)} `), true);
});
