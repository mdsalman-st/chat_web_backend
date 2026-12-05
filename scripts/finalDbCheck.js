import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const uri = process.env.MONGO_URI || process.env.MONGODB_URI || process.env.DATABASE_URL;

async function runFinalCheck() {
  await mongoose.connect(uri);
  const db = mongoose.connection.db;

  // 1. boardconfigs collection ke saare 4 documents dekhein
  const boardConfigs = await db.collection('boardconfigs').find({}).toArray();

  // 2. Class 12 ke saare subjects aur unke chapters check karein
  const class12Summary = await db.collection('chapters').aggregate([
    { $match: { $or: [{ class: 12 }, { classLevel: '12' }] } },
    {
      $group: {
        _id: {
          boardCode: '$boardCode',
          subjectCode: '$subjectCode',
          subject: '$subject',
          medium: '$medium',
          stream: '$stream'
        },
        count: { $sum: 1 },
        chapters: {
          $push: {
            no: '$chapterNo',
            name: '$chapterName',
            title: '$title',
            publicId: '$cloudinaryPublicId',
            hasText: { $cond: [{ $ifNull: ['$extractedText', false] }, true, false] }
          }
        }
      }
    },
    { $sort: { '_id.subjectCode': 1, '_id.medium': 1 } }
  ]).toArray();

  let report = `=====================================================\n`;
  report += `1️⃣ BOARDCONFIGS COLLECTION (4 Docs)\n`;
  report += `=====================================================\n`;
  report += JSON.stringify(boardConfigs, null, 2) + '\n\n';

  report += `=====================================================\n`;
  report += `2️⃣ CLASS 12 CHAPTERS DETAILED CHECK\n`;
  report += `=====================================================\n`;
  report += JSON.stringify(class12Summary, null, 2);

  const outPath = path.resolve(__dirname, 'final_db_check.txt');
  fs.writeFileSync(outPath, report, 'utf-8');
  console.log('✅ Saved to backend/scripts/final_db_check.txt');

  await mongoose.disconnect();
}

runFinalCheck();
