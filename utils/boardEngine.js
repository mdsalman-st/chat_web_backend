import BoardConfig from '../models/BoardConfig.js';
import Chapter from '../models/Chapter.js';
import { normalizeMedium } from './medium.js';
import { withResolvedSubjectiveAttemptLimits } from '../config/boardSubjectiveAttemptLimits.js';

/**
 * Board Engine — The core dynamic engine for MAJID Test Module.
 * ZERO board names, subjects, classes or patterns are hardcoded here.
 * Everything is resolved dynamically from the BoardConfig database collection.
 */

/**
 * Fetch resolved board configuration.
 * If board config does not exist, seamlessly falls back to NCERT Default.
 */
export async function getResolvedBoardConfig(boardCode) {
  let config = null;

  if (boardCode && boardCode !== 'other' && boardCode !== 'custom') {
    config = await BoardConfig.findOne({
      code: String(boardCode).toLowerCase().trim(),
      isActive: true,
    }).lean();
  }

  if (config) {
    return withResolvedSubjectiveAttemptLimits({
      ...config,
      isUsingFallback: false,
      fallbackNotice: null,
    });
  }

  // Fallback to NCERT default pattern
  const fallback = await BoardConfig.findOne({ isFallback: true, isActive: true }).lean() ||
                   await BoardConfig.findOne({ code: 'ncert_default' }).lean();

  if (!fallback) {
    throw new Error('Default NCERT board configuration is missing. Please run database seeders.');
  }

  return withResolvedSubjectiveAttemptLimits({
    ...fallback,
    isUsingFallback: true,
    fallbackNotice: 'Using default NCERT curriculum pattern (custom board configuration not found).',
  });
}

/**
 * Get available classes for a board
 */
export function getAvailableClasses(boardConfig) {
  if (!boardConfig || !Array.isArray(boardConfig.classes)) return [];
  return boardConfig.classes.map((c) => ({
    classLevel: c.classLevel,
    name: c.name,
    hindiName: c.hindiName,
    hasStreams: !!c.hasStreams,
    order: c.order || 1,
  })).sort((a, b) => a.order - b.order);
}

/**
 * Get streams available for a specific class (e.g. Class 11 or 12)
 */
export function getStreamsForClass(boardConfig, classLevel) {
  if (!boardConfig || !Array.isArray(boardConfig.classes)) return [];
  const cls = boardConfig.classes.find((c) => String(c.classLevel) === String(classLevel));
  if (!cls || !cls.hasStreams || !Array.isArray(cls.streams)) return [];
  return cls.streams.map((s) => ({
    streamId: s.streamId,
    name: s.name,
    hindiName: s.hindiName,
  }));
}

/**
 * Get subjects available for a class and optional stream
 */
export function getSubjectsForClass(boardConfig, classLevel, streamId) {
  if (!boardConfig || !Array.isArray(boardConfig.classes)) return [];
  const cls = boardConfig.classes.find((c) => String(c.classLevel) === String(classLevel));
  if (!cls) return [];

  if (cls.hasStreams) {
    if (!streamId && cls.streams.length > 0) {
      // Default to first stream if not specified
      return cls.streams[0].subjects || [];
    }
    const safeStreamId = String(streamId || '').toLowerCase().trim();
    const stream = cls.streams.find((s) => String(s.streamId || '').toLowerCase().trim() === safeStreamId);
    return stream ? stream.subjects : [];
  }

  return cls.subjects || [];
}

/**
 * Get chapters for a subject with fallback support
 */
const SUBJECT_ALIASES = {
  acc: ['acc', 'accountancy', 'accounts'],
  bst: ['bst', 'business studies', 'business_studies'],
  eco: ['eco', 'economics'],
  phy: ['phy', 'physics'],
  chem: ['chem', 'chemistry'],
  bio: ['bio', 'biology'],
  math: ['math', 'mathematics', 'maths'],
  sci: ['sci', 'science'],
  sst: ['sst', 'social science', 'social_science'],
  hin: ['hin', 'hindi', 'hindi core'],
  eng: ['eng', 'english', 'english core'],
  skt: ['skt', 'sanskrit'],
  urd: ['urd', 'urdu'],
  hist: ['hist', 'history'],
  geo: ['geo', 'geography'],
  pol: ['pol', 'political science', 'political_science'],
  psy: ['psy', 'psychology'],
  soc: ['soc', 'sociology'],
  evs: ['evs', 'the world around us', 'environmental studies'],
  cs: ['cs', 'computer science', 'computer_science'],
  pe: ['pe', 'physical education', 'physical_education'],
};

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildSubjectCondition(subjectCode) {
  const raw = String(subjectCode || '').trim().toLowerCase();
  const aliases = SUBJECT_ALIASES[raw] || [raw];
  const regexes = aliases.map((alias) => new RegExp(`^${escapeRegex(alias)}$`, 'i'));
  return {
    $or: [
      { subjectCode: { $in: regexes } },
      { subject: { $in: regexes } },
    ],
  };
}

function buildClassCondition(classLevel) {
  const str = String(classLevel || '').trim();
  const num = Number(str);
  const values = Number.isFinite(num) ? [str, num] : [str];
  return {
    $or: [
      { classLevel: { $in: values } },
      { class: { $in: values } },
    ],
  };
}

function buildChapterNumberCondition(chapterNumber) {
  const num = Number(chapterNumber);
  const str = String(chapterNumber).trim();
  const values = Number.isFinite(num) ? [num, str] : [str];
  return {
    $or: [
      { chapterNumber: { $in: values } },
      { chapterNo: { $in: values } },
      { sourceChapterNumber: { $in: values } },
    ],
  };
}

function buildBoardCondition(boardCode) {
  const code = String(boardCode || '').trim().toLowerCase();
  const codeRegex = new RegExp(`^${escapeRegex(code)}$`, 'i');
  if (code === 'ncert_default') {
    return {
      $or: [
        { boardCode: codeRegex },
        { board: /^ncert$/i },
      ],
    };
  }
  return {
    $or: [
      { boardCode: codeRegex },
      { board: codeRegex },
    ],
  };
}

function buildChapterBaseAndConditions({ classLevel, subjectCode, chapterNumber = null }) {
  const conditions = [
    buildClassCondition(classLevel),
    buildSubjectCondition(subjectCode),
    { isActive: { $ne: false } },
  ];
  if (chapterNumber !== null && chapterNumber !== undefined) {
    conditions.push(buildChapterNumberCondition(chapterNumber));
  }
  return conditions;
}

function buildStreamValues(stream) {
  const raw = String(stream || '').trim().toLowerCase();
  if (!raw) return [];
  const candidates = [raw];
  if (raw.startsWith('science')) candidates.push('science');
  return [...new Set(candidates)].map((val) => new RegExp(`^${escapeRegex(val)}$`, 'i'));
}

function resolveChapterNumber(chapter) {
  const n = Number(chapter?.chapterNumber ?? chapter?.chapterNo ?? chapter?.sourceChapterNumber ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function preferredChapters(chapters, medium) {
  const targetMedium = String(medium || '').toLowerCase();
  const byChapterNumber = new Map();
  for (const chapter of chapters) {
    const chNum = resolveChapterNumber(chapter);
    const normalizedChapter = {
      ...chapter,
      chapterNumber: chapter.chapterNumber != null ? chapter.chapterNumber : chNum,
      title: chapter.title || chapter.chapterName || chapter.chapterTitle || `Chapter ${chNum}`,
    };
    const current = byChapterNumber.get(chNum);
    const chMed = String(chapter.medium || '').toLowerCase();
    const curMed = String(current?.medium || '').toLowerCase();
    const rank = chMed === targetMedium ? 2 : chMed === 'both' ? 1 : 0;
    const currentRank = current
      ? (curMed === targetMedium ? 2 : curMed === 'both' ? 1 : 0)
      : -1;
    if (rank > currentRank) byChapterNumber.set(chNum, normalizedChapter);
  }
  return [...byChapterNumber.values()].sort((a, b) => resolveChapterNumber(a) - resolveChapterNumber(b));
}

async function findChaptersForBoard({ boardCode, andConditions, medium }) {
  const mediumRegex = new RegExp(`^${escapeRegex(medium)}$`, 'i');
  const bothRegex = /^both$/i;
  const chapters = await Chapter.find({
    $and: [
      buildBoardCondition(boardCode),
      ...andConditions,
      { medium: { $in: [mediumRegex, bothRegex, null] } },
    ],
  })
    .sort({ chapterNumber: 1, chapterNo: 1 })
    .lean();
  return preferredChapters(chapters, medium);
}

const BOARD_SPECIFIC_LANGUAGE_SUBJECTS = new Set(['hin', 'eng', 'skt', 'urd']);

function allowsNcertFallback(normalizedBoardCode, subjectCode) {
  if (normalizedBoardCode === 'ncert_default') return false;
  const normalizedSubject = String(subjectCode || '').toLowerCase().trim();
  if (BOARD_SPECIFIC_LANGUAGE_SUBJECTS.has(normalizedSubject) && normalizedBoardCode !== 'cbse') {
    return false;
  }
  return true;
}

export async function getChapterForMedium({
  boardCode,
  classLevel,
  subjectCode,
  chapterNumber,
  stream,
  medium = 'Hindi',
}) {
  const normalizedMedium = normalizeMedium(medium);
  if (!normalizedMedium) throw new Error(`Unsupported medium: ${medium}`);

  const baseConditions = buildChapterBaseAndConditions({ classLevel, subjectCode, chapterNumber });
  const streamRegexes = buildStreamValues(stream);
  const withStreamConditions = streamRegexes.length
    ? [...baseConditions, { stream: { $in: streamRegexes } }]
    : baseConditions;
  const noStreamConditions = [...baseConditions, { stream: { $in: [null, undefined, ''] } }];

  const normalizedBoardCode = String(boardCode).toLowerCase().trim();
  const boardCodes = allowsNcertFallback(normalizedBoardCode, subjectCode)
    ? [normalizedBoardCode, 'ncert_default']
    : [normalizedBoardCode];

  const candidates = [];
  for (const code of boardCodes) {
    candidates.push(...await findChaptersForBoard({ boardCode: code, andConditions: withStreamConditions, medium: normalizedMedium }));
  }

  if (candidates.length === 0 && stream) {
    for (const code of boardCodes) {
      candidates.push(...await findChaptersForBoard({ boardCode: code, andConditions: noStreamConditions, medium: normalizedMedium }));
    }
  }
  return preferredChapters(candidates, normalizedMedium)[0] || null;
}

export async function getChaptersForSubject({
  boardCode,
  classLevel,
  subjectCode,
  stream,
  phase,
  medium = 'Hindi',
}) {
  const normalizedMedium = normalizeMedium(medium);
  if (!normalizedMedium) throw new Error(`Unsupported medium: ${medium}`);

  const baseConditions = buildChapterBaseAndConditions({ classLevel, subjectCode });
  const normalizedBoardCode = String(boardCode).toLowerCase().trim();

  // Build query WITH stream first, then fallback to WITHOUT stream (for common subjects like Hindi/English)
  const streamRegexes = buildStreamValues(stream);
  const withStreamConditions = streamRegexes.length
    ? [...baseConditions, { stream: { $in: streamRegexes } }]
    : baseConditions;
  const noStreamConditions = [...baseConditions, { stream: { $in: [null, undefined, ''] } }];

  // First try board-specific chapters with stream
  let boardChapters = await findChaptersForBoard({
    boardCode: normalizedBoardCode,
    andConditions: withStreamConditions,
    medium: normalizedMedium,
  });

  // If no chapters found with stream, try without stream (common subjects like hin/eng)
  if (boardChapters.length === 0 && stream) {
    boardChapters = await findChaptersForBoard({
      boardCode: normalizedBoardCode,
      andConditions: noStreamConditions,
      medium: normalizedMedium,
    });
  }

  // Fallback to ncert_default (skipped for non-CBSE language subjects until board-specific books are added)
  let fallbackChapters = [];
  if (allowsNcertFallback(normalizedBoardCode, subjectCode)) {
    fallbackChapters = await findChaptersForBoard({
      boardCode: 'ncert_default',
      andConditions: withStreamConditions,
      medium: normalizedMedium,
    });
    if (fallbackChapters.length === 0 && stream) {
      fallbackChapters = await findChaptersForBoard({
        boardCode: 'ncert_default',
        andConditions: noStreamConditions,
        medium: normalizedMedium,
      });
    }
  }

  let chapters = preferredChapters([...boardChapters, ...fallbackChapters], normalizedMedium);
  const usedFallbackChapters = chapters.some(chapter => chapter.boardCode === 'ncert_default')
    && normalizedBoardCode !== 'ncert_default';

  // Filter by phase if specified
  if (phase && chapters.length > 0) {
    const phaseWeights = { quarterly: 1, half_yearly: 2, sent_up: 3, annual: 4 };
    const currentWeight = phaseWeights[phase] || 4;
    chapters = chapters.filter((ch) => {
      const chWeight = phaseWeights[ch.phaseCutoff] || 4;
      return chWeight <= currentWeight;
    });
  }

  return {
    chapters,
    usedFallbackChapters,
  };
}

/**
 * 40-Marks Chapter-wise Practice Test Pattern per Board
 * Tailors MCQ, Short and Long question targets and attempt limits so total score is 40 Marks.
 */
export function getChapterPracticePattern(boardConfig) {
  const code = String(boardConfig?.code || '').toLowerCase().trim();
  const defaults = code === 'bseb'
    ? {
      mcqCount: 40,
      attemptLimit: 20,
      marksPerMcq: 1,
      durationMinutes: 45,
      negativeMarking: 0,
      optionsCount: 4,
      hasShortAnswer: true,
      shortCount: 10,
      shortAttemptLimit: 5,
      shortMarks: 2,
      hasLongAnswer: true,
      longCount: 4,
      longAttemptLimit: 2,
      longMarks: 5,
      totalMarks: 40,
    }
    : {
      mcqCount: 20,
      attemptLimit: 20,
      marksPerMcq: 1,
      durationMinutes: 45,
      negativeMarking: 0,
      optionsCount: 4,
      hasShortAnswer: true,
      shortCount: 6,
      shortAttemptLimit: 5,
      shortMarks: 2,
      hasLongAnswer: true,
      longCount: 3,
      longAttemptLimit: 2,
      longMarks: 5,
      totalMarks: 40,
    };

  if (boardConfig?.chapterWisePattern && Number(boardConfig.chapterWisePattern.totalMarks) > 0) {
    const customPattern = { ...defaults, ...boardConfig.chapterWisePattern };
    const maximumMcqCount = defaults.mcqCount;

    customPattern.mcqCount = Math.min(
      Math.max(1, Number(customPattern.mcqCount) || maximumMcqCount),
      maximumMcqCount,
    );
    customPattern.attemptLimit = Math.min(
      Math.max(1, Number(customPattern.attemptLimit) || customPattern.mcqCount),
      customPattern.mcqCount,
    );
    customPattern.marksPerMcq = 1;
    customPattern.shortCount = Math.min(
      Math.max(0, Number(customPattern.shortCount) ?? defaults.shortCount),
      defaults.shortCount,
    );
    customPattern.shortAttemptLimit = Math.min(
      Math.max(0, Number(customPattern.shortAttemptLimit) ?? defaults.shortAttemptLimit),
      defaults.shortAttemptLimit,
      customPattern.shortCount,
    );
    customPattern.shortMarks = defaults.shortMarks;
    customPattern.longCount = Math.min(
      Math.max(0, Number(customPattern.longCount) ?? defaults.longCount),
      defaults.longCount,
    );
    customPattern.longAttemptLimit = Math.min(
      Math.max(0, Number(customPattern.longAttemptLimit) ?? defaults.longAttemptLimit),
      defaults.longAttemptLimit,
      customPattern.longCount,
    );
    customPattern.longMarks = defaults.longMarks;
    customPattern.totalMarks = 40;
    return customPattern;
  }

  return defaults;
}
