import Chapter from '../models/Chapter.js';
import Question from '../models/Question.js';

/**
 * Book-layer resolver & helpers
 * Chapter collection uses boardCode: 'ncert_default' and stream: null/'main'/stream-specific
 * Question collection uses exam boardCode (bseb, cbse, up_board) and stream
 */

const MIN_SOURCE_TEXT_LENGTH = 200;

const EXAM_TO_BOOK = {
  ncert_default: 'ncert_default',
  bseb: 'ncert_default',
  cbse: 'ncert_default',
  up_board: 'ncert_default',
};

/**
 * Resolve exam board code to book-layer board code
 * @param {string|undefined} boardCode - Exam board code from frontend
 * @returns {string} Book-layer board code (always 'ncert_default' for current data)
 */
export function resolveBookCode(boardCode) {
  if (!boardCode) return 'ncert_default';
  const normalized = String(boardCode).toLowerCase().trim();
  return EXAM_TO_BOOK[normalized] ?? 'ncert_default';
}

/**
 * Build Chapter query — NEVER includes stream filter
 * @param {Object} params - { boardCode, subjectCode, classLevel, chapterNumber?, medium? }
 * @returns {Object} Mongoose query object
 */
export function buildChapterQuery({ boardCode, subjectCode, classLevel, chapterNumber, medium, ...extra }) {
  if (extra.stream !== undefined && extra.stream !== null && extra.stream !== '') {
    console.warn('[bookScope] buildChapterQuery received stream — ignoring it for Chapter lookup');
  }
  const bookCode = resolveBookCode(boardCode);
  
  const query = {
    boardCode: bookCode,
    subjectCode: String(subjectCode).toLowerCase().trim(),
    classLevel: String(classLevel).trim(),
    isActive: { $ne: false },
  };
  
  if (chapterNumber !== undefined && chapterNumber !== null) {
    query.chapterNumber = Number(chapterNumber);
  }
  
  if (medium) {
    query.medium = medium;
  }
  
  // NEVER add stream filter — Chapter.stream is mixed [null, 'main', 'arts', 'commerce', 'science']
  // Adding stream: null would miss 'main'/'commerce'/'science' chapters
  // Adding stream: 'commerce' would miss null/'main' chapters
  
  return query;
}

/**
 * Find single chapter by exam-level params
 * @param {Object} params - { boardCode, subjectCode, classLevel, chapterNumber, medium, stream? }
 * @returns {Promise<Object|null>} Chapter document or null
 */
export async function findChapterByScope({ boardCode, subjectCode, classLevel, chapterNumber, medium }) {
  const query = buildChapterQuery({ boardCode, subjectCode, classLevel, chapterNumber, medium });
  return Chapter.findOne(query).lean();
}

/**
 * Extract usable source text from chapter document
 * @param {Object} chapter - Chapter document
 * @returns {string} Trimmed source text
 */
export function getChapterSourceText(chapter) {
  if (!chapter) return '';
  return [chapter.extractedText, chapter.sourceText, chapter.text]
    .find((text) => typeof text === 'string' && text.trim())
    ?.trim() || '';
}

/**
 * Check if source text is usable for AI generation
 * @param {string} text - Source text
 * @returns {boolean}
 */
export function isSourceTextUsable(text) {
  return typeof text === 'string' && text.trim().length >= MIN_SOURCE_TEXT_LENGTH;
}

/**
 * 2-step Question find with fallback
 * Step 1: exam-level (original boardCode + stream)
 * Step 2: book-level (resolved boardCode + stream: null) — ONLY if Step 1 returns 0
 * @param {Object} filter - { boardCode, stream, subjectCode, classLevel, ...other Question filters }
 * @param {Object} options - Mongoose options (sort, limit, select, lean)
 * @returns {Promise<Array>} Question documents
 */
export async function findQuestionsWithFallback(filter, options = {}) {
  const { boardCode, stream, ...rest } = filter;

  const find = async (query) => {
    const { select, sort, limit, lean = true } = options;
    let request = Question.find(query, select);
    if (sort) request = request.sort(sort);
    if (limit !== undefined) request = request.limit(limit);
    if (lean) request = request.lean();
    return request;
  };

  // Step 1: exam-level query
  const examFilter = { boardCode, stream, ...rest };
  let results = await find(examFilter);

  // Step 2: fallback to book-level ONLY if Step 1 empty
  if (results.length === 0) {
    const bookCode = resolveBookCode(boardCode);
    // Only fallback if exam board differs from book code
    if (bookCode !== String(boardCode).toLowerCase().trim()) {
      const bookFilter = { 
        boardCode: bookCode, 
        stream: null,  // EXPLICIT null — not omitted
        ...rest 
      };
      results = await find(bookFilter);
    }
  }
  
  return results;
}

/**
 * 2-step Question count with fallback (same logic as findQuestionsWithFallback)
 * @param {Object} filter - { boardCode, stream, subjectCode, classLevel, ...other Question filters }
 * @returns {Promise<number>} Count
 */
export async function countQuestionsWithFallback(filter) {
  const { boardCode, stream, ...rest } = filter;
  
  // Step 1: exam-level
  const examFilter = { boardCode, stream, ...rest };
  let count = await Question.countDocuments(examFilter);
  
  // Step 2: fallback
  if (count === 0) {
    const bookCode = resolveBookCode(boardCode);
    if (bookCode !== String(boardCode).toLowerCase().trim()) {
      const bookFilter = { 
        boardCode: bookCode, 
        stream: null,
        ...rest 
      };
      count = await Question.countDocuments(bookFilter);
    }
  }
  
  return count;
}

/**
 * 2-step Question distinct with fallback
 * @param {string} field - Field to get distinct values for (e.g., 'subtopic')
 * @param {Object} filter - { boardCode, stream, subjectCode, classLevel, ...other Question filters }
 * @returns {Promise<Array>} Distinct values
 */
export async function distinctQuestionsWithFallback(field, filter) {
  const { boardCode, stream, ...rest } = filter;
  
  // Step 1: exam-level
  const examFilter = { boardCode, stream, ...rest };
  let values = await Question.distinct(field, examFilter);
  
  // Step 2: fallback
  if (values.length === 0) {
    const bookCode = resolveBookCode(boardCode);
    if (bookCode !== String(boardCode).toLowerCase().trim()) {
      const bookFilter = { 
        boardCode: bookCode, 
        stream: null,
        ...rest 
      };
      values = await Question.distinct(field, bookFilter);
    }
  }
  
  return values;
}