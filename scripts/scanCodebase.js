import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const backendDir = path.resolve(__dirname, '..');

// Jin folders ko scan karna hai
const targetFolders = ['routes', 'controllers', 'models', 'services', 'tests'];
const keywords = [
  'chapters',
  'prepare',
  'boardCode',
  'subjectCode',
  'cloudinaryUrl',
  'cloudinaryPublicId',
  'extractedText',
  'chapterNo',
  'chapterNumber',
  'classLevel',
  'boardconfigs',
  'stream'
];

let report = `=====================================================\n`;
report += `🔍 BACKEND CODEBASE AUDIT REPORT\n`;
report += `=====================================================\n\n`;

function scanDirectory(dirPath) {
  if (!fs.existsSync(dirPath)) return;

  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      scanDirectory(fullPath);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      const content = fs.readFileSync(fullPath, 'utf-8');
      const lines = content.split('\n');
      const matchedLines = [];

      lines.forEach((line, index) => {
        const hasKeyword = keywords.some((kw) => line.includes(kw));
        if (hasKeyword) {
          matchedLines.push(`   Line ${index + 1}: ${line.trim()}`);
        }
      });

      if (matchedLines.length > 0) {
        const relativePath = path.relative(backendDir, fullPath);
        report += `📄 FILE: ${relativePath}\n`;
        report += `-----------------------------------------------------\n`;
        report += matchedLines.join('\n') + '\n\n';
      }
    }
  }
}

targetFolders.forEach((folder) => {
  scanDirectory(path.join(backendDir, folder));
});

const outputPath = path.resolve(__dirname, 'codebase_audit.txt');
fs.writeFileSync(outputPath, report, 'utf-8');

console.log(`✅ Codebase scan complete!`);
console.log(`👉 VS Code mein 'backend/scripts/codebase_audit.txt' open karein.`);
