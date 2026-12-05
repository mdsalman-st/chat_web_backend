import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const uri = process.env.MONGO_URI || process.env.MONGODB_URI || process.env.DATABASE_URL;

async function generateReport() {
  if (!uri) {
    console.error('❌ .env file mein MONGO_URI ya MONGODB_URI nahi mila!');
    process.exit(1);
  }

  try {
    await mongoose.connect(uri);
    console.log('✅ Connected! 1.2K chapters scan ho rahe hain...');

    const db = mongoose.connection.db;
    const collection = db.collection('chapters');

    const total = await collection.countDocuments();

    // 1. Saare unique fields aur unke types check karein
    const sampleDocs = await collection.find({}).limit(100).toArray();
    const fieldTypes = {};
    sampleDocs.forEach((doc) => {
      Object.entries(doc).forEach(([key, value]) => {
        const type = Array.isArray(value) ? 'Array' : value === null ? 'null' : typeof value;
        if (!fieldTypes[key]) fieldTypes[key] = new Set();
        fieldTypes[key].add(type);
      });
    });

    // 2. Poora 1.2K data Board + Class + Subject + Medium ke hisaab se group karein
    const breakdown = await collection.aggregate([
      {
        $group: {
          _id: {
            boardCode: '$boardCode',
            class: '$class',
            subjectCode: '$subjectCode',
            medium: '$medium',
          },
          totalChapters: { $sum: 1 },
          chaptersList: { $push: '$chapterNo' },
          missingTextCount: {
            $sum: {
              $cond: [{ $or: [{ $eq: ['$extractedText', null] }, { $eq: ['$extractedText', ''] }, { $not: ['$extractedText'] }] }, 1, 0]
            }
          },
          missingUrlCount: {
            $sum: {
              $cond: [{ $or: [{ $eq: ['$cloudinaryUrl', null] }, { $eq: ['$cloudinaryUrl', ''] }, { $not: ['$cloudinaryUrl'] }] }, 1, 0]
            }
          }
        }
      },
      { $sort: { '_id.boardCode': 1, '_id.class': 1, '_id.subjectCode': 1, '_id.medium': 1 } }
    ]).toArray();

    // 3. Ek clean sample document (bina extractedText ke)
    const sampleDoc = await collection.findOne({}, { projection: { extractedText: 0 } });

    // Report taiyar karein
    let report = `=====================================================\n`;
    report += `📊 MONGODB CHAPTERS AUDIT REPORT (Total: ${total} Docs)\n`;
    report += `=====================================================\n\n`;

    report += `1️⃣ FIELDS & DATA TYPES:\n`;
    for (const [key, types] of Object.entries(fieldTypes)) {
      report += `   - ${key}: [${[...types].join(', ')}]\n`;
    }

    report += `\n2️⃣ SUBJECT-WISE BREAKDOWN (All 1.2K Docs):\n`;
    report += `-----------------------------------------------------\n`;
    breakdown.forEach((item) => {
      const { boardCode, class: cls, subjectCode, medium } = item._id;
      const sortedCh = item.chaptersList.filter(n => n != null).sort((a, b) => a - b);
      report += `Board: ${boardCode} | Class: ${cls} | Subject: ${subjectCode} | Medium: ${medium}\n`;
      report += `   -> Count: ${item.totalChapters} | Chapters: [${sortedCh.join(', ')}]\n`;
      if (item.missingTextCount > 0 || item.missingUrlCount > 0) {
        report += `   -> ⚠️ Missing Text: ${item.missingTextCount}, Missing URL: ${item.missingUrlCount}\n`;
      }
    });

    report += `\n3️⃣ SAMPLE DOCUMENT STRUCTURE (Without extractedText):\n`;
    report += `-----------------------------------------------------\n`;
    report += JSON.stringify(sampleDoc, null, 2);

    // File mein save karein
    const outputPath = path.resolve(__dirname, 'chapters_report.txt');
    fs.writeFileSync(outputPath, report, 'utf-8');

    console.log(`\n🎉 Report save ho gayi hai: ${outputPath}`);
    console.log(`👉 VS Code mein 'backend/scripts/chapters_report.txt' open karke dekh lein.`);

  } catch (err) {
    console.error('❌ Error:', err.message);
  } finally {
    await mongoose.disconnect();
  }
}

generateReport();
