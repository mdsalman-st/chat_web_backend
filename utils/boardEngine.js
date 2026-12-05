import BoardConfig from '../models/BoardConfig.js';
import Chapter from '../models/Chapter.js';
import { normalizeMedium } from './medium.js';
import { withResolvedSubjectiveAttemptLimits } from '../config/boardSubjectiveAttemptLimits.js';
import { buildChapterQuery, resolveBookCode } from './bookScope.js';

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

  // Use bookScope resolver — NEVER include stream filter in Chapter query
  const query = buildChapterQuery({ boardCode, subjectCode, classLevel, chapterNumber, medium: normalizedMedium });
  
  const chapter = await Chapter.findOne(query).lean();
  if (!chapter) return null;
  
  return chapter;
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

  // Use bookScope resolver — NEVER include stream filter in Chapter query
  const query = buildChapterQuery({ boardCode, subjectCode, classLevel, medium: normalizedMedium });
  
  let chapters = await Chapter.find(query).sort({ chapterNumber: 1 }).lean();
  chapters = preferredChapters(chapters, normalizedMedium);
  
  // Track if we're using ncert_default fallback for non-ncert boards
  const normalizedBoardCode = String(boardCode).toLowerCase().trim();
  const bookCode = resolveBookCode(boardCode);
  const usedFallbackChapters = bookCode === 'ncert_default' && normalizedBoardCode !== 'ncert_default';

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
