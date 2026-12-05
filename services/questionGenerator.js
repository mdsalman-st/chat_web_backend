import Chapter from '../models/Chapter.js';
import Question from '../models/Question.js';
import GenerationJob from '../models/GenerationJob.js';
import TestAttempt from '../models/TestAttempt.js';
import { executeAiJsonWithFailover } from '../utils/aiClient.js';
import { getChapterPracticePattern, getResolvedBoardConfig } from '../utils/boardEngine.js';
import { chapterTitleForMedium, normalizeMedium } from '../utils/medium.js';
import { extractTextFromPdf } from './pdfTextExtractor.js';
import {
  countQuestionsWithFallback,
  distinctQuestionsWithFallback,
  findChapterByScope,
  findQuestionsWithFallback,
  getChapterSourceText,
  isSourceTextUsable,
} from '../utils/bookScope.js';

const LEASE_MS = 2 * 60 * 1000;
const HEARTBEAT_MS = 30 * 1000;
const CLIENT_ACTIVITY_TIMEOUT_MS = 90 * 1000;
const MAX_SOURCE_TEXT_CHARS = 120_000;
const MAX_TOPIC_BANK_MCQS = 140;

export function shuffleArray(items) {
  const arr = [...(items || [])];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function normalizeTopicName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isTopicCovered(topic, normalizedCoveredList) {
  const normTopic = normalizeTopicName(topic);
  if (!normTopic) return true;
  if (normalizedCoveredList.includes(normTopic)) return true;
  const topicWords = normTopic.split(' ').filter((w) => w.length > 2);
  return normalizedCoveredList.some((cov) => {
    if (cov.includes(normTopic) || normTopic.includes(cov)) return true;
    if (topicWords.length >= 2) {
      const matched = topicWords.filter((w) => cov.includes(w));
      return matched.length >= Math.ceil(topicWords.length * 0.65);
    }
    return false;
  });
}

function findUncoveredTopics(chapterTopics = [], coveredSubtopics = []) {
  const normalizedCovered = coveredSubtopics.map(normalizeTopicName).filter(Boolean);
  return chapterTopics.filter((topic) => !isTopicCovered(topic, normalizedCovered));
}

function isUsableQuestionCandidate(candidate, stage) {
  if (!candidate || typeof candidate !== 'object') return false;
  if (candidate.type && String(candidate.type).toLowerCase() !== stage) return false;
  if (typeof candidate.questionText !== 'string' || !candidate.questionText.trim()) return false;
  if (!Number.isFinite(Number(candidate.marks)) || Number(candidate.marks) <= 0) return false;

  if (stage !== 'mcq') {
    return typeof candidate.modelAnswer === 'string' && Boolean(candidate.modelAnswer.trim());
  }

  if (!Array.isArray(candidate.options) || candidate.options.length !== 4) return false;
  const options = candidate.options;
  const keys = options.map((option) => String(option?.key || '').toUpperCase());
  const correctOption = String(candidate.correctOption || '').toUpperCase();
  return ['A', 'B', 'C', 'D'].every((key) => keys.includes(key))
    && new Set(keys).size === 4
    && options.every((option) => typeof option?.text === 'string' && option.text.trim())
    && keys.includes(correctOption);
}

async function ensureChapterTopics(chapter, sourceText) {
  if (!chapter) return [];
  if (Array.isArray(chapter.topics) && chapter.topics.length > 0) {
    return chapter.topics;
  }
  const excerpt = buildSourceTextExcerpt(sourceText);
  if (!excerpt) return [];

  try {
    const prompt = `Read the following NCERT chapter text and list ALL distinct syllabus topics, concepts, laws, formulas, or sub-sections that can be tested in a board exam.
Return ONLY a JSON object with this schema: { "topics": ["Topic 1", "Topic 2", ...] }
Keep topic names concise (2-6 words each), non-overlapping, and cover 100% of the chapter.

Chapter Text:
---
${excerpt.slice(0, 60_000)}
---`;

    const aiResp = await executeAiJsonWithFailover({
      prompt,
      systemInstruction: 'Extract a clean, complete list of chapter topics in JSON only.',
      taskType: 'fast',
      timeoutMs: 60_000,
    });
    const rawTopics = Array.isArray(aiResp.result?.topics) ? aiResp.result.topics : [];
    const seen = new Set();
    const topics = [];
    for (const item of rawTopics) {
      const clean = String(item || '').trim();
      const norm = normalizeTopicName(clean);
      if (clean && norm && !seen.has(norm)) {
        seen.add(norm);
        topics.push(clean);
      }
      if (topics.length >= 45) break;
    }
    if (topics.length > 0) {
      await Chapter.updateOne({ _id: chapter._id }, { $set: { topics } }).catch(() => {});
      chapter.topics = topics;
    }
    return topics;
  } catch (err) {
    console.warn('[QuestionGeneration] Topic extraction skipped:', err.message);
    return [];
  }
}
const INITIAL_MCQ_BATCH_SIZE = 10;
const FOLLOW_UP_MCQ_BATCH_SIZE = 20;
const SHORT_BATCH_SIZE = 8;
const LONG_BATCH_SIZE = 4;
const MAX_EMPTY_BATCHES = 6; // ⭐ BUG FIX 1: 3 se badhakar 6 kiya taaki AI ko zyada chances mile
const AUTOMATIC_RETRY_BASE_DELAY_MS = 30 * 1000;
const AUTOMATIC_RETRY_MAX_DELAY_MS = 5 * 60 * 1000;
const MAX_AUTOMATIC_RETRIES = 5;

let workerScheduled = false;
let workerRunning = false;
let recoveryTimer = null;

function extractRawSourceText(sourceText) {
  if (!sourceText) return '';
  if (typeof sourceText === 'string') return sourceText;
  if (typeof sourceText === 'object' && typeof sourceText.text === 'string') {
    return sourceText.text;
  }
  return '';
}

function getChapterPdfUrl(chapter) {
  if (!chapter) return '';
  return String(chapter.cloudinaryUrl || chapter.pdfUrl || '').trim();
}

export async function ensureChapterSourceAvailable({
  boardCode,
  classLevel,
  stream = null,
  subjectCode,
  chapterNumber,
  medium = 'Hindi',
}) {
  const chapter = await findChapterByScope({
    boardCode,
    classLevel,
    stream,
    subjectCode,
    chapterNumber,
    medium,
  });

  if (!chapter) {
    const err = new Error('Is chapter ka data database mein available nahi hai. AI question generation nahi kiya ja sakta.');
    err.statusCode = 404;
    err.retryable = false;
    throw err;
  }

  let effectiveSourceText = getChapterSourceText(chapter);
  const pdfUrl = getChapterPdfUrl(chapter);
  if (!effectiveSourceText && pdfUrl) {
    console.log(`[QuestionGeneration] Checking & extracting source text from Cloudinary PDF for Chapter ${chapterNumber}...`);
    effectiveSourceText = (await extractTextFromPdf(pdfUrl) || '').trim();
    if (effectiveSourceText) {
      await Chapter.updateOne(
        { _id: chapter._id },
        { $set: { sourceText: effectiveSourceText } },
      ).catch((err) => console.warn('[QuestionGeneration] Failed to cache extracted sourceText:', err.message));
    }
  }

  if (!effectiveSourceText) {
    const err = new Error('Is chapter ka study material database aur Cloudinary dono par available nahi hai, isliye AI test generate nahi ho sakta.');
    err.statusCode = 422;
    err.retryable = false;
    throw err;
  }

  return { chapter, sourceText: effectiveSourceText };
}

function buildSourceTextExcerpt(sourceText) {
  const normalized = extractRawSourceText(sourceText).replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  if (normalized.length <= MAX_SOURCE_TEXT_CHARS) return normalized;

  // Keep material from the beginning, middle, and end of longer chapters so
  // every generated batch is grounded in more than just the opening pages.
  const chunkSize = Math.floor(MAX_SOURCE_TEXT_CHARS / 3);
  const lastStart = Math.max(0, normalized.length - chunkSize);
  const middleStart = Math.max(
    chunkSize,
    Math.floor((normalized.length - chunkSize) / 2),
  );
  return [
    '[Beginning of chapter]\n' + normalized.slice(0, chunkSize),
    '[Middle of chapter]\n' + normalized.slice(middleStart, middleStart + chunkSize),
    '[End of chapter]\n' + normalized.slice(lastStart),
  ].join('\n\n');
}

export function getAutomaticGenerationRetryAt(retryCount, now = Date.now(), providerRetryAfterMs = 0) {
  const retryExponent = Math.min(Math.max(0, Number(retryCount) || 0), 4);
  const delayMs = Math.min(
    AUTOMATIC_RETRY_MAX_DELAY_MS,
    AUTOMATIC_RETRY_BASE_DELAY_MS * (2 ** retryExponent),
  );
  return new Date(now + Math.max(delayMs, Number(providerRetryAfterMs) || 0));
}

export function getNextGenerationBatch(counts, targets) {
  for (const stage of ['mcq', 'short', 'long']) {
    if (counts[stage] >= targets[stage]) continue;
    const batchLimit = stage === 'mcq'
      ? (counts.mcq === 0 ? INITIAL_MCQ_BATCH_SIZE : FOLLOW_UP_MCQ_BATCH_SIZE)
      : (stage === 'short' ? SHORT_BATCH_SIZE : LONG_BATCH_SIZE);
    return {
      stage,
      batchSize: Math.min(batchLimit, targets[stage] - counts[stage]),
    };
  }
  return null;
}

function jobScope(job) {
  return {
    boardCode: job.boardCode.toLowerCase(),
    classLevel: String(job.classLevel),
    stream: job.stream || null,
    subjectCode: job.subjectCode.toLowerCase(),
    chapterNumber: Number(job.chapterNumber),
    medium: job.medium,
    isHardMode: job.isHardMode ? true : { $ne: true },
  };
}

function progressPercent(counts, targets) {
  const totalTarget = targets.mcq + targets.short + targets.long;
  if (!totalTarget) return 100;
  const completed = Math.min(counts.mcq, targets.mcq)
    + Math.min(counts.short, targets.short)
    + Math.min(counts.long, targets.long);
  return Math.min(99, Math.floor((completed / totalTarget) * 100));
}

async function countQuestions(scope, type) {
  const filter = {
    ...scope,
    type,
    isActive: true,
    status: 'verified',
  };
  return countQuestionsWithFallback(filter);
}

export function buildChapterJobKey({
  boardCode,
  classLevel,
  stream = null,
  subjectCode,
  chapterNumber,
  medium,
  isHardMode = false,
  generationMode = 'board_exam',
}) {
  const normMedium = normalizeMedium(medium);
  if (!normMedium) throw new Error(`Unsupported medium: ${medium}`);
  if (!['board_exam', 'mcq_practice'].includes(generationMode)) {
    throw new Error(`Unsupported question generation mode: ${generationMode}`);
  }
  const streamKey = stream ? `_${String(stream).trim().toLowerCase()}` : '';
  const modeKey = generationMode === 'mcq_practice' ? '_mcq_practice' : '';
  return `${boardCode.toLowerCase()}_${classLevel}_${subjectCode.toLowerCase()}_${chapterNumber}_${normMedium.toLowerCase()}${streamKey}_${isHardMode ? 'hard' : 'normal'}${modeKey}`;
}

export async function queueOrGetChapterJob({
  boardCode,
  classLevel,
  stream = null,
  subjectCode,
  chapterNumber,
  medium = 'Hindi',
  isHardMode = false,
  generationMode = 'board_exam',
  targetCount = 10,
  marksPerMcq = 1,
  targetShortCount = 0,
  shortMarks = 2,
  targetLongCount = 0,
  longMarks = 5,
}) {
  const normMedium = normalizeMedium(medium);
  if (!normMedium) throw new Error(`Unsupported medium: ${medium}`);

  const normalizedStream = stream ? String(stream).trim().toLowerCase() : null;
  const jobKey = buildChapterJobKey({
    boardCode, classLevel, stream: normalizedStream, subjectCode, chapterNumber,
    medium: normMedium, isHardMode, generationMode,
  });
  let job = await GenerationJob.findOne({ jobKey });
  const targets = {
    mcq: Math.max(0, Number(targetCount) || 0),
    short: Math.max(0, Number(targetShortCount) || 0),
    long: Math.max(0, Number(targetLongCount) || 0),
  };

  if (job?.status === 'completed') {
    const scope = jobScope(job);
    const [mcqCount, shortCount, longCount] = await Promise.all([
      countQuestions(scope, 'mcq'),
      countQuestions(scope, 'short'),
      countQuestions(scope, 'long'),
    ]);
    if (mcqCount >= targets.mcq && shortCount >= targets.short && longCount >= targets.long) return job;
  }

  if (job && job.status !== 'failed') {
    job = await GenerationJob.findByIdAndUpdate(job._id, {
      $set: {
        targetCount: targets.mcq,
        targetShortCount: targets.short,
        targetLongCount: targets.long,
        status: (job.status === 'completed' || job.status === 'cancelled') ? 'queued' : job.status,
        lastClientPingAt: new Date(),
        nonRetryable: false,
        marksPerMcq: Number(marksPerMcq) || 1,
        shortMarks: Number(shortMarks) || 2,
        longMarks: Number(longMarks) || 5,
      },
    }, { new: true });
  } else {
    try {
      job = await GenerationJob.findOneAndUpdate({ jobKey }, {
        $set: {
          jobKey,
          boardCode: boardCode.toLowerCase(),
          classLevel: String(classLevel),
          stream: normalizedStream,
          subjectCode: subjectCode.toLowerCase(),
          chapterNumber: Number(chapterNumber),
          medium: normMedium,
          isHardMode: !!isHardMode,
          generationMode,
          status: 'queued',
          generationStage: 'mcq',
          progressPercent: 0,
          progressMessage: 'Waiting for question generation…',
          targetCount: targets.mcq,
          targetShortCount: targets.short,
          targetLongCount: targets.long,
          marksPerMcq: Number(marksPerMcq) || 1,
          shortMarks: Number(shortMarks) || 2,
          longMarks: Number(longMarks) || 5,
          workerLeaseUntil: null,
          automaticRetryCount: 0,
          emptyBatchCount: 0,
          nextRetryAt: null,
          lastClientPingAt: new Date(),
          nonRetryable: false,
          startedAt: null,
          completedAt: null,
          error: null,
        },
      }, { upsert: true, new: true, setDefaultsOnInsert: true });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      const existingJob = await GenerationJob.findOne({ jobKey });
      if (!existingJob) throw error;
      job = await GenerationJob.findByIdAndUpdate(existingJob._id, {
        $set: {
          targetCount: targets.mcq,
          targetShortCount: targets.short,
          targetLongCount: targets.long,
          marksPerMcq: Number(marksPerMcq) || 1,
          shortMarks: Number(shortMarks) || 2,
          longMarks: Number(longMarks) || 5,
        },
      }, { new: true });
    }
  }

  scheduleWorker();
  return job;
}

function scheduleWorker() {
  if (workerScheduled || workerRunning) return;
  workerScheduled = true;
  setImmediate(() => {
    workerScheduled = false;
    runWorker().catch((error) => console.error('[QuestionGeneration] Worker error:', error));
  });
}

export async function hasActiveDemandForJob(job) {
  if (!job || job.status === 'cancelled') return false;

  // Both test-select.js (every 2s) and test-live.js (every 4s) ping the server.
  // If no student has pinged within 90s, they left/closed the tab — stop AI generation.
  const lastPing = job.lastClientPingAt ? new Date(job.lastClientPingAt).getTime() : 0;
  const lastTouch = Math.max(lastPing, job.createdAt ? new Date(job.createdAt).getTime() : 0);
  if ((Date.now() - lastTouch) > CLIENT_ACTIVITY_TIMEOUT_MS) {
    return false;
  }

  return true;
}

export async function cancelJobIfNoActiveStudents(jobId) {
  if (!jobId) return false;
  const activeAttemptCount = await TestAttempt.countDocuments({
    generationJobId: jobId,
    status: 'in_progress',
  });
  if (activeAttemptCount > 0) return false;

  const result = await GenerationJob.updateOne(
    { _id: jobId, status: { $in: ['queued', 'running'] } },
    {
      $set: {
        status: 'cancelled',
        workerLeaseUntil: null,
        progressMessage: 'Test ended — AI question generation stopped.',
      },
    },
  );
  return (result.modifiedCount || 0) > 0;
}

export async function recoverFailedActiveAttemptJobs() {
  const activeJobIds = await TestAttempt.distinct('generationJobId', {
    status: 'in_progress',
    generationJobId: { $ne: null },
  });
  if (!activeJobIds.length) return 0;

  const result = await GenerationJob.updateMany(
    {
      _id: { $in: activeJobIds },
      status: 'failed',
      nonRetryable: { $ne: true },
      error: { $not: /No valid textbook source text|study material.*available nahi|database mein available nahi/i },
    },
    {
      $set: {
        status: 'queued',
        nextRetryAt: null,
        workerLeaseUntil: null,
        emptyBatchCount: 0,
        error: null,
        progressMessage: 'Automatically resuming question generation for your active exam. Existing questions are preserved.',
      },
    },
  );
  return result.modifiedCount || 0;
}

async function runWorker() {
  if (workerRunning) return;
  workerRunning = true;
  try {
    while (true) {
      const now = new Date();
      const job = await GenerationJob.findOneAndUpdate({
        $or: [
          {
            status: 'queued',
            $or: [
              { nextRetryAt: null },
              { nextRetryAt: { $exists: false } },
              { nextRetryAt: { $lte: now } },
            ],
          },
          { status: 'running', $or: [{ workerLeaseUntil: null }, { workerLeaseUntil: { $lte: now } }] },
        ],
      }, {
        $set: { status: 'running', workerLeaseUntil: new Date(now.getTime() + LEASE_MS) },
        }, {
        sort: { updatedAt: 1, createdAt: 1 },
        new: true,
      });
      if (!job) break;
      if (!(await hasActiveDemandForJob(job))) {
        console.log(`[QuestionGeneration] Job ${job._id} has no active student waiting. Stopping generation.`);
        await GenerationJob.updateOne(
          { _id: job._id, status: 'running' },
          {
            $set: {
              status: 'cancelled',
              workerLeaseUntil: null,
              progressMessage: 'Student exited — AI question generation stopped.',
            },
          },
        );
        continue;
      }
      if (!job.startedAt) {
        await GenerationJob.updateOne({ _id: job._id }, { $set: { startedAt: now } });
      }

      const heartbeat = setInterval(() => {
        GenerationJob.updateOne(
          { _id: job._id, status: 'running' },
          { $set: { workerLeaseUntil: new Date(Date.now() + LEASE_MS) } },
        ).catch((error) => console.error('[QuestionGeneration] Lease renewal failed:', error));
      }, HEARTBEAT_MS);
      heartbeat.unref?.();

      try {
        await runGenerationAndVerification(job);
      } catch (error) {
        const retryCount = Number(job.automaticRetryCount) || 0;
        const isNonRetryable = error?.retryable === false;
        const nextRetryAt = isNonRetryable
          ? null
          : getAutomaticGenerationRetryAt(retryCount, Date.now(), error.retryAfterMs);
        const nextRetryCount = retryCount + 1;
        const willRetry = !isNonRetryable && nextRetryCount < MAX_AUTOMATIC_RETRIES;
        const errorMessage = error instanceof Error ? error.message : String(error);
        console.error(
          `[QuestionGeneration] Job ${job._id} generation attempt ${nextRetryCount} failed; ${
            willRetry ? `retrying at ${nextRetryAt.toISOString()}` : 'marking the job failed'
          }:`,
          error
        );
        await GenerationJob.updateOne({ _id: job._id }, {
          $set: {
            status: willRetry ? 'queued' : 'failed',
            automaticRetryCount: nextRetryCount,
            nextRetryAt: willRetry ? nextRetryAt : null,
            nonRetryable: isNonRetryable,
            error: errorMessage,
            progressMessage: willRetry
              ? `Question generation is temporarily unavailable. Automatically retrying in ${Math.ceil((nextRetryAt.getTime() - Date.now()) / 1000)} seconds. Existing questions are preserved.`
              : 'Question generation failed after repeated attempts. Existing questions are preserved; please retry.',
            workerLeaseUntil: null,
          },
        });
        continue;
      } finally {
        clearInterval(heartbeat);
        await new Promise(resolve => setTimeout(resolve, 10000));
      }
    }
  } finally {
    workerRunning = false;
  }
}

export function startQuestionGenerationWorker() {
  if (recoveryTimer) return;
  const recoverAndSchedule = async () => {
    try {
      const recoveredCount = await recoverFailedActiveAttemptJobs();
      if (recoveredCount > 0) {
        console.warn(`[QuestionGeneration] Automatically resumed ${recoveredCount} failed job(s) linked to active exams.`);
      }
    } catch (error) {
      console.error('[QuestionGeneration] Failed to recover active exam jobs:', error);
    }
    scheduleWorker();
  };
  recoverAndSchedule();
  recoveryTimer = setInterval(recoverAndSchedule, 10 * 1000);
  recoveryTimer.unref?.();
}

async function generateBatch({ job, stage, batchSize, chapterTitle, sourceText, boardName, scope, uncoveredTopics = [] }) {
  const isMcq = stage === 'mcq';
  const typeLabel = isMcq ? 'multiple-choice questions' : `${stage}-answer subjective questions`;

  if (!isSourceTextUsable(sourceText)) {
    const guardError = new Error('Chapter source text too short');
    guardError.statusCode = 422;
    guardError.retryable = false;
    throw guardError;
  }

  // Token-optimised duplicate avoidance: fetch subtopics + short stems instead of full question texts
  const previousQuestions = await findQuestionsWithFallback({
    ...scope,
    type: stage,
    isActive: true,
    status: 'verified',
  }, {
    select: 'questionText subtopic',
    sort: { createdAt: -1 },
    limit: 50,
  });

  const previousQuestionTexts = previousQuestions
    .map((question) => String(question.questionText || '').trim())
    .filter(Boolean);

  // Collect unique covered subtopics for the prompt (very few tokens)
  const coveredSubtopics = [...new Set(
    previousQuestions
      .map((q) => String(q.subtopic || '').trim())
      .filter(Boolean),
  )];

  // Build short stems: first 80 chars of each question (saves 70-80% tokens vs full text)
  const shortStems = previousQuestionTexts
    .slice(0, 20)
    .map((text) => text.slice(0, 80) + (text.length > 80 ? '…' : ''));

  // Build the dedup + uncovered-topic targeting section for the prompt
  let dedupSection = '';
  if (Array.isArray(uncoveredTopics) && uncoveredTopics.length > 0) {
    dedupSection += `Priority UNCOVERED chapter topics (focus on creating questions from these topics first, and set each question's "subtopic" field to the EXACT matching topic string from this list):\n${uncoveredTopics.slice(0, 20).map((t) => `- ${t}`).join('\n')}\n\n`;
  }
  if (coveredSubtopics.length) {
    dedupSection += `Already covered subtopics (avoid repeating these):\n${coveredSubtopics.join(', ')}\n\n`;
  }
  if (shortStems.length) {
    dedupSection += `Do not repeat or paraphrase these already generated questions:\n${shortStems.map((s) => `- ${s}`).join('\n')}`;
  }

  // ⭐ BUG FIX 2: Sirf single language ka schema
  const schema = isMcq
    ? `{ "type":"mcq", "questionText":"...", "options":[{"key":"A","text":"..."},{"key":"B","text":"..."},{"key":"C","text":"..."},{"key":"D","text":"..."}], "correctOption":"A", "explanation":"...", "marks":1, "difficulty":"Medium", "subtopic":"..." }`
    : `{ "type":"${stage}", "questionText":"...", "modelAnswer":"...", "marks":${stage === 'short' ? job.shortMarks || 2 : job.longMarks || 5}, "difficulty":"Medium", "subtopic":"..." }`;
    
  const chapterSource = buildSourceTextExcerpt(sourceText);
  if (!chapterSource) {
    const sourceError = new Error(`No valid textbook source text is available for ${chapterTitle}. Add chapter source text or upload a valid PDF.`);
    sourceError.retryable = false;
    throw sourceError;
  }

  // Dynamic Language Instruction based on student's selected medium
  const langInstruction = `Write all questions, options, explanations, and answers strictly in ${job.medium} language only. Do not include translations in any other language.`;

  const prompt = `Generate EXACTLY ${batchSize} new ${typeLabel} for the selected board and chapter.
Board: ${boardName}
Class ${job.classLevel}${job.stream ? ` | Stream: ${job.stream}` : ''} | Subject ${job.subjectCode} | Chapter ${job.chapterNumber} (${chapterTitle}) | Language: ${job.medium}
${langInstruction}

Base every question, answer, and explanation only on the NCERT chapter source below. Do not add facts that are absent from it. Questions must stay within this chapter's syllabus, avoid duplicates, and match the board's expected difficulty.

NCERT chapter source:
---
${chapterSource}
---
${dedupSection}
Schema: { "questions": [ ${schema} ] }
Return strict JSON format only. Do not add any markdown, backticks, or extra text.`;

  const extractCandidates = (res) => {
    if (Array.isArray(res)) return res;
    if (!res || typeof res !== 'object') return null;
    if (Array.isArray(res.questions)) return res.questions;
    if (Array.isArray(res.mcqs)) return res.mcqs;
    if (Array.isArray(res.items)) return res.items;
    if (Array.isArray(res.data)) return res.data;
    if (Array.isArray(res.data?.questions)) return res.data.questions;
    return null;
  };

  const aiResponse = await executeAiJsonWithFailover({
    prompt,
    systemInstruction: `Create clear, syllabus-bound examination questions for ${boardName}.`,
    taskType: 'heavy',
    timeoutMs: 180_000,
    validateResult: (result) => {
      const list = extractCandidates(result);
      return Array.isArray(list) && list.some((candidate) => isUsableQuestionCandidate(candidate, stage));
    },
  });

  const candidates = extractCandidates(aiResponse.result);
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new Error(`AI returned no ${stage} questions.`);
  }

  const previousQuestionKeys = new Set(previousQuestionTexts.map((text) => text.toLowerCase().replace(/\s+/g, ' ')));
  let inserted = 0;
  
  for (const candidate of candidates) {
    if (inserted >= batchSize) break;
    if (!candidate || typeof candidate !== 'object') continue;
    
    // ⭐ BUG FIX 4: Type Validation (Agar AI short bhej de mcq ki jagah toh skip karo)
    if (candidate.type && String(candidate.type).toLowerCase() !== stage) continue;

    const questionText = typeof candidate.questionText === 'string' ? candidate.questionText.trim() : '';
    const marks = Number(candidate.marks);
    if (!questionText || !Number.isFinite(marks) || marks <= 0) continue;
    if (previousQuestionKeys.has(questionText.toLowerCase().replace(/\s+/g, ' '))) continue;

    // ⭐ BUG FIX 5: Single language save logic
    const questionFields = {
      ...scope,
      isHardMode: !!job.isHardMode,
      questionText,
      hindiQuestionText: job.medium === 'Hindi' ? questionText : '', 
      difficulty: ['Easy', 'Medium', 'Hard'].includes(candidate.difficulty) ? candidate.difficulty : 'Medium',
      subtopic: typeof candidate.subtopic === 'string' ? candidate.subtopic.trim() : '',
      chapterTitle,
      type: stage,
      marks,
      isAiGenerated: true,
      sourceLabel: 'AI-generated board-pattern question',
      status: 'verified',
      verifiedBy: 'ai-structured-generation',
      isActive: true,
      options: [],
    };

    if (isMcq) {
      const options = Array.isArray(candidate.options) ? candidate.options : [];
      const normalizedOptions = options.map((option) => ({
        key: String(option.key || '').toUpperCase(),
        text: String(option.text || '').trim(),
        hindiText: job.medium === 'Hindi' ? String(option.text || '').trim() : '',
      }));
      const keys = new Set(normalizedOptions.map((option) => option.key));
      const correctOption = String(candidate.correctOption || '').toUpperCase();
      
      if (normalizedOptions.length !== 4
        || ['A', 'B', 'C', 'D'].some((key) => !keys.has(key))
        || normalizedOptions.some((option) => !option.text)
        || !keys.has(correctOption)) continue;
        
      questionFields.options = normalizedOptions;
      questionFields.correctOption = correctOption;
      questionFields.explanation = String(candidate.explanation || '');
      questionFields.marks = Number(job.marksPerMcq) || marks;
    } else {
      const modelAnswer = String(candidate.modelAnswer || '').trim();
      if (!modelAnswer) continue;
      questionFields.modelAnswer = modelAnswer;
      questionFields.hindiModelAnswer = job.medium === 'Hindi' ? modelAnswer : '';
    }

    const result = await Question.updateOne(
      { ...scope, type: stage, questionText },
      { $setOnInsert: questionFields },
      { upsert: true },
    );
    if (result.upsertedCount) inserted++;
  }
  return inserted;
}

async function updateJobProgress(job, stage, counts, targets, emptyBatchCount) {
  const stageTarget = targets[stage];
  const stageCount = counts[stage];
  await GenerationJob.updateOne({ _id: job._id, status: { $ne: 'cancelled' } }, {
    $set: {
      status: 'queued',
      generationStage: stage,
      verifiedCount: counts.mcq,
      verifiedShortCount: counts.short,
      verifiedLongCount: counts.long,
      progressPercent: progressPercent(counts, targets),
      progressMessage: `Generating ${stage} questions (${Math.min(stageCount, stageTarget)}/${stageTarget})…`,
      workerLeaseUntil: null,
      automaticRetryCount: 0,
      error: null,
      emptyBatchCount,
      nextRetryAt: null,
    },
  });
  job.automaticRetryCount = 0;
  job.emptyBatchCount = emptyBatchCount;
  job.nextRetryAt = null;
}

async function runGenerationAndVerification(job) {
  const freshJob = await GenerationJob.findById(job._id).lean();
  if (!freshJob || freshJob.status === 'cancelled' || !(await hasActiveDemandForJob(freshJob))) {
    await GenerationJob.updateOne(
      { _id: job._id, status: { $in: ['queued', 'running'] } },
      { $set: { status: 'cancelled', workerLeaseUntil: null, progressMessage: 'Student exited — AI question generation stopped.' } },
    );
    return;
  }

  const boardConfig = await getResolvedBoardConfig(job.boardCode);
  const chapter = await findChapterByScope({
    boardCode: job.boardCode,
    classLevel: job.classLevel,
    stream: job.stream,
    subjectCode: job.subjectCode,
    chapterNumber: job.chapterNumber,
    medium: job.medium,
  });
  if (!chapter) {
    const chapterError = new Error('Chapter not found for the requested board, class, subject, chapter, and medium.');
    chapterError.statusCode = 404;
    chapterError.retryable = false;
    throw chapterError;
  }
  const chapterTitle = chapter
    ? chapterTitleForMedium(chapter, job.medium)
    : `Chapter ${job.chapterNumber}`;
  const scope = jobScope(job);
  const targets = {
    mcq: Math.max(0, Number(job.targetCount) || 0),
    short: Math.max(0, Number(job.targetShortCount) || 0),
    long: Math.max(0, Number(job.targetLongCount) || 0),
  };
  const counts = {
    mcq: await countQuestions(scope, 'mcq'),
    short: await countQuestions(scope, 'short'),
    long: await countQuestions(scope, 'long'),
  };

  const boardPattern = getChapterPracticePattern(boardConfig);
  const minFullBank = {
    mcq: Math.max(targets.mcq, Number(boardPattern.mcqCount) || 20),
    short: boardPattern.hasShortAnswer ? Math.max(targets.short, Number(boardPattern.shortCount) || 0) : targets.short,
    long: boardPattern.hasLongAnswer ? Math.max(targets.long, Number(boardPattern.longCount) || 0) : targets.long,
  };
  const hasFull40MarkBank = counts.mcq >= minFullBank.mcq
    && counts.short >= minFullBank.short
    && counts.long >= minFullBank.long;

  let nextBatch = getNextGenerationBatch(counts, targets);

  // If minimum 40-mark test counts are met (board_exam mode), check whether 100% of chapter topics are covered.
  // Once isTopicBankComplete is true, we stop calling AI permanently for this chapter.
  if (!nextBatch && job.generationMode !== 'mcq_practice' && hasFull40MarkBank && chapter && !chapter.isTopicBankComplete && Array.isArray(chapter.topics) && chapter.topics.length > 0) {
    const coveredSubtopics = await distinctQuestionsWithFallback('subtopic', { ...scope, isActive: true, status: 'verified' });
    const uncovered = findUncoveredTopics(chapter.topics, coveredSubtopics);
    if (uncovered.length > 0 && counts.mcq < MAX_TOPIC_BANK_MCQS) {
      nextBatch = {
        stage: 'mcq',
        batchSize: Math.min(10, MAX_TOPIC_BANK_MCQS - counts.mcq),
        uncoveredTopics: uncovered,
      };
    } else {
      await Chapter.updateOne({ _id: chapter._id }, { $set: { isTopicBankComplete: true } }).catch(() => {});
      chapter.isTopicBankComplete = true;
    }
  }

  if (nextBatch && nextBatch.batchSize > 0) {
    const isTopicFill = Array.isArray(nextBatch.uncoveredTopics) && nextBatch.uncoveredTopics.length > 0;
    const stageTarget = isTopicFill ? MAX_TOPIC_BANK_MCQS : targets[nextBatch.stage];
    const remainingNeeded = Math.max(0, stageTarget - counts[nextBatch.stage]);
    const cappedBatchSize = Math.min(nextBatch.batchSize, remainingNeeded);
    if (cappedBatchSize <= 0) {
      return;
    }

    let effectiveSourceText = getChapterSourceText(chapter);
    const pdfUrl = getChapterPdfUrl(chapter);
    if (!effectiveSourceText.trim() && pdfUrl) {
      console.log(`[QuestionGeneration] Extracting source text from Cloudinary PDF for ${chapterTitle}...`);
      effectiveSourceText = await extractTextFromPdf(pdfUrl);
      if (effectiveSourceText.trim()) {
        await Chapter.updateOne(
          { _id: chapter._id },
          { $set: { sourceText: effectiveSourceText } },
        ).catch((err) => console.warn('[QuestionGeneration] Failed to cache extracted sourceText:', err.message));
      }
    }

    if (!effectiveSourceText.trim()) {
      const sourceError = new Error(`No valid textbook source text is available for ${chapterTitle}. Add chapter source text or upload a valid PDF.`);
      sourceError.retryable = false;
      throw sourceError;
    }

    if (!isSourceTextUsable(effectiveSourceText)) {
      const sourceError = new Error('Chapter source text too short');
      sourceError.statusCode = 422;
      sourceError.retryable = false;
      throw sourceError;
    }

    // Re-check before spending AI API quota in case student left during PDF extraction
    const preAiJob = await GenerationJob.findById(job._id).lean();
    if (!preAiJob || preAiJob.status === 'cancelled' || !(await hasActiveDemandForJob(preAiJob))) {
      await GenerationJob.updateOne(
        { _id: job._id, status: { $in: ['queued', 'running'] } },
        { $set: { status: 'cancelled', workerLeaseUntil: null, progressMessage: 'Student exited — AI question generation stopped.' } },
      );
      return;
    }

    const chapterTopics = await ensureChapterTopics(chapter, effectiveSourceText);
    const coveredSubtopics = chapterTopics.length
      ? await distinctQuestionsWithFallback('subtopic', { ...scope, isActive: true, status: 'verified' })
      : [];
    const uncoveredTopics = nextBatch.uncoveredTopics || findUncoveredTopics(chapterTopics, coveredSubtopics);

    const inserted = await generateBatch({
      job,
      stage: nextBatch.stage,
      batchSize: cappedBatchSize,
      chapterTitle,
      sourceText: effectiveSourceText,
      boardName: boardConfig.name,
      scope,
      uncoveredTopics,
    });
    counts[nextBatch.stage] = await countQuestions(scope, nextBatch.stage);
    const emptyBatchCount = inserted ? 0 : (Number(job.emptyBatchCount) || 0) + 1;
    
    if (emptyBatchCount >= MAX_EMPTY_BATCHES) {
      if (counts.mcq >= 3) {
        console.log(`[QuestionGeneration] Job ${job._id} has ${counts.mcq} questions ready. Marking completed.`);
        await GenerationJob.updateOne({ _id: job._id }, {
          $set: {
            status: 'completed',
            progressPercent: 100,
            progressMessage: `Questions are ready (${counts.mcq} MCQs).`,
            completedAt: new Date(),
            workerLeaseUntil: null,
            error: null,
          }
        });
        return;
      }
      throw new Error(`Could not create distinct, valid ${nextBatch.stage} questions after ${MAX_EMPTY_BATCHES} AI batches.`);
    }
    await updateJobProgress(job, nextBatch.stage, counts, targets, emptyBatchCount);
    return;
  }

  const finalCount = counts.mcq + counts.short + counts.long;
  if (chapter) {
    await Chapter.updateOne({ _id: chapter._id }, {
      $set: {
        questionCount: finalCount,
        verifiedQuestionCount: finalCount,
        isLive: true,
      },
    });
  }
  await GenerationJob.updateOne({ _id: job._id }, {
    $set: {
      status: 'completed',
      generationStage: 'completed',
      progressPercent: 100,
      progressMessage: `Ready! ${counts.mcq} MCQs, ${counts.short} short-answer and ${counts.long} long-answer questions.`,
      verifiedCount: counts.mcq,
      verifiedShortCount: counts.short,
      verifiedLongCount: counts.long,
      workerLeaseUntil: null,
      automaticRetryCount: 0,
      emptyBatchCount: 0,
      error: null,
      completedAt: new Date(),
    },
  });
}