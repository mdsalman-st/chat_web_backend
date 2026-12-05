<p align="center">
  <img src="../public/logo.jpg" alt="MAJID Logo" width="120" height="120" style="border-radius: 20px;" />
</p>

<h1 align="center">MAJID — Backend API</h1>

<p align="center">
  <strong>RESTful API Server & AI Engine for MAJID EdTech Platform</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-18+-339933?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js" />
  <img src="https://img.shields.io/badge/Express.js-4.x-000000?style=for-the-badge&logo=express&logoColor=white" alt="Express" />
  <img src="https://img.shields.io/badge/MongoDB-Atlas-47A248?style=for-the-badge&logo=mongodb&logoColor=white" alt="MongoDB" />
  <img src="https://img.shields.io/badge/Google_Gemini-AI-4285F4?style=for-the-badge&logo=google&logoColor=white" alt="Gemini AI" />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Render-Deployed-46E3B7?style=flat-square&logo=render&logoColor=white" alt="Render" />
  <img src="https://img.shields.io/badge/Cloudinary-Storage-3448C5?style=flat-square&logo=cloudinary&logoColor=white" alt="Cloudinary" />
  <img src="https://img.shields.io/badge/Socket.io-Realtime-010101?style=flat-square&logo=socket.io&logoColor=white" alt="Socket.io" />
  <img src="https://img.shields.io/badge/License-Proprietary-d4a843?style=flat-square" alt="License" />
</p>

---

## 📖 About

This is the backend server for **MAJID** — an AI-powered EdTech platform for Indian board exam preparation (BSEB, CBSE, UP Board). It handles authentication, test management, AI-powered question generation, handwritten answer evaluation, and the complete platform API.

Built with **Node.js + Express**, powered by **MongoDB Atlas** for data storage and **Google Gemini AI** for intelligent question generation and answer sheet evaluation.

---

## 🏗️ Architecture

```
┌─────────────────┐     HTTPS      ┌──────────────────┐
│   Frontend      │ ◄────────────► │   Express API    │
│   (Vercel)      │                │   (Render)       │
└─────────────────┘                └────────┬─────────┘
                                            │
                    ┌───────────────────────┼───────────────────────┐
                    │                       │                       │
            ┌───────▼───────┐     ┌────────▼────────┐    ┌────────▼────────┐
            │  MongoDB      │     │  Google Gemini   │    │  Cloudinary     │
            │  Atlas        │     │  AI API          │    │  CDN            │
            │  (Database)   │     │  (Question Gen   │    │  (PDF/Image     │
            │               │     │   + Evaluation)  │    │   Storage)      │
            └───────────────┘     └─────────────────┘    └─────────────────┘
```

---

## ✨ Core Features

### 🔐 Authentication & Security
- JWT-based authentication with automatic token expiry
- Password hashing with **bcrypt** (salt + pepper)
- OTP-based email verification for sensitive operations (email change, password reset)
- Role-based access control (Student, Subject Admin, Admin, Super Admin)
- CORS strict whitelisting with origin validation
- Rate limiting (anti-brute force) with `express-rate-limit`
- Security headers with `helmet`
- NoSQL injection prevention with `express-mongo-sanitize`
- Request body size limits (50MB for uploads)

### 🤖 AI Pipeline
- **Question Generation** — Automated MCQ generation using Google Gemini AI
  - Board-specific, chapter-wise question creation
  - Supports multiple mediums (Hindi, English)
  - Intelligent deduplication to avoid repeat questions
  - Circular Gemini API key rotation for load balancing
  - Background worker with job queue system
- **Handwritten Answer Evaluation** — AI-powered subjective answer grading
  - PDF/image upload → text extraction → Gemini evaluation
  - Detailed scoring with section-wise breakdown and feedback
  - Cloudinary integration for secure document storage

### 📝 Test Management
- Board-aware test creation with official exam patterns
- Strictly enforced 40-mark chapter tests and full-length mock tests
- 100% chapter topic-coverage question bank with smart MCQ shuffling and automatic stop on student exit
- Multi-field DB & Cloudinary mapping (`boardCode`/`board`, `classLevel`/`class`, `subjectCode`/`subject`, `chapterNumber`/`chapterNo`, `sourceText`/`extractedText`/`text`)
- Source-availability guard before AI calls (blocks generation without spending API quota if DB & Cloudinary lack chapter source)
- Coming Soon handling for non-CBSE board-specific language subjects until state textbooks are uploaded
- Timed test sessions with auto-submission
- Detailed result analytics with percentile calculation
- Question flagging system for quality control

### 📊 Admin System
- **Dashboard** — Real-time platform statistics (users, tests, papers)
- **User Management** — View, search, and manage all registered users
- **Question Bank** — Browse, filter, and manage AI-generated questions
- **Paper Management** — Official paper ingestion with Cloudinary PDF extraction
- **AI Health Monitor** — Track Gemini API key status, usage, and rotation
- **Audit Logs** — Complete activity trail for administrative actions
- **Broadcast** — Push notifications to all students
- **Maintenance Mode** — Toggle student platform availability

### 🔧 Platform Services
- **Smart Question Cleaner** — Automated daily cleanup of low-quality questions (3:30 AM IST)
- **PDF Text Extraction** — Multi-method PDF parsing (Cloudinary OCR + fallback)
- **Email Service** — Transactional emails via Brevo (OTP, results, notifications)
- **PDF Report Generation** — Downloadable test result reports with charts
- **Real-time Communication** — Socket.io for live notifications

---

## 🛠️ Tech Stack

| Component | Technology |
|-----------|-----------|
| **Runtime** | Node.js 18+ |
| **Framework** | Express.js 4.x |
| **Database** | MongoDB Atlas (Mongoose ODM) |
| **AI Engine** | Google Gemini 2.0 Flash |
| **File Storage** | Cloudinary (PDFs, Images) |
| **Email** | Brevo (Sendinblue) SMTP |
| **Real-time** | Socket.io |
| **Auth** | JWT + bcrypt |
| **PDF Generation** | @napi-rs/canvas + custom renderer |
| **Security** | Helmet, CORS, Rate Limit, Mongo Sanitize |
| **Hosting** | Render (Web Service) |

---

## 📁 Project Structure

```
backend/
├── server.js                    # App entry point, middleware, routes
├── package.json                 # Dependencies & scripts
│
├── config/
│   └── db.js                    # MongoDB Atlas connection
│
├── models/
│   ├── user.js                  # User schema (Student, Admin, Super Admin)
│   ├── Question.js              # AI-generated question schema
│   ├── TestAttempt.js           # Student test attempt records
│   ├── GenerationJob.js         # AI question generation job queue
│   ├── BoardConfig.js           # Board exam configuration
│   ├── Chapter.js               # Chapter/subject mapping
│   ├── OfficialPaper.js         # Official board papers
│   ├── SubjectiveSubmission.js  # Handwritten answer submissions
│   ├── PlatformConfig.js        # Platform settings (social links, etc.)
│   ├── Notification.js          # Push notification records
│   ├── Feedback.js              # Student feedback & ratings
│   ├── AiKeyUsage.js            # Gemini API key usage tracking
│   ├── QuestionFlag.js          # Question quality flags
│   ├── DemandBoard.js           # Board demand requests
│   ├── note.js                  # User notes
│   ├── task.js                  # User tasks
│   ├── Room.js                  # Chat rooms
│   └── Message.js               # Chat messages
│
├── routes/
│   ├── auth.js                  # Auth routes (login, signup, OTP)
│   ├── tests.js                 # Test routes (boards, subjects, attempts)
│   ├── admin.js                 # Admin routes (stats, users, questions)
│   ├── adminExtras.js           # Admin extras (AI health, audit)
│   ├── adminPaperRoutes.js      # Paper management routes
│   ├── adminQuestionRoutes.js   # Question management routes
│   ├── superAdminPaperRoutes.js # Super admin paper routes
│   ├── subjective.js            # Subjective evaluation routes
│   ├── paper.js                 # Official paper routes
│   ├── feedback.js              # Feedback routes
│   ├── health.js                # Health check endpoint
│   ├── notes.js                 # Notes CRUD routes
│   ├── tasks.js                 # Tasks CRUD routes
│   └── rooms.js                 # Chat room routes
│
├── controllers/
│   ├── authController.js        # Auth business logic
│   ├── testController.js        # Test business logic
│   ├── adminController.js       # Admin business logic
│   ├── paperController.js       # Paper ingestion logic
│   ├── subjectiveController.js  # Subjective evaluation logic
│   ├── noteController.js        # Notes CRUD logic
│   ├── taskController.js        # Tasks CRUD logic
│   └── roomController.js        # Chat room logic
│
├── services/
│   ├── questionGenerator.js     # AI question generation worker
│   ├── handwritingEvaluator.js  # AI handwriting evaluation worker
│   ├── questionCleaner.js       # Automated question quality cleanup
│   ├── aiService.js             # Gemini AI interaction layer
│   ├── paperIngestion.js        # PDF paper parsing & import
│   ├── pdfService.js            # PDF report generation
│   ├── pdfParserService.js      # PDF content parsing
│   ├── pdfTextExtractor.js      # PDF text extraction utilities
│   ├── cloudinaryUploader.js    # Cloudinary file upload service
│   ├── chapterGenerator.js      # Chapter structure generation
│   └── analysisQueue.js         # Analysis job queue
│
├── middleware/
│   ├── authMiddleware.js        # JWT token verification
│   ├── adminMiddleware.js       # Admin role verification
│   ├── requireSubjectAccess.js  # Subject-level access control
│   └── uploadPdf.js             # Multer PDF upload handler
│
├── utils/
│   ├── aiClient.js              # Gemini API client with key rotation
│   ├── boardEngine.js           # Board-specific exam logic
│   ├── generateToken.js         # JWT token generator
│   ├── mailer.js                # Brevo email sender
│   ├── medium.js                # Language/medium utilities
│   └── resultRelease.js         # Result release scheduling
│
├── sockets/                     # Socket.io event handlers
├── seeders/                     # Database seed scripts
├── tests/                       # Test suite
├── uploads/                     # Temporary upload directory
└── fonts/                       # PDF generation fonts
```

---

## 🚀 Getting Started

### Prerequisites
- **Node.js** 18 or higher
- **MongoDB Atlas** account (free tier works)
- **Google Gemini API** key(s)
- **Cloudinary** account
- **Brevo** account (for emails)

### Installation

```bash
# Clone the repository
git clone https://github.com/mdsalman-st/chat_web_backend.git
cd chat_web_backend

# Install dependencies
npm install

# Create environment file
cp .env.example .env
# Edit .env with your credentials (see below)

# Start development server
node server.js
```

### Environment Variables

Create a `.env` file in the root directory:

```env
# Server
PORT=5000

# MongoDB
MONGO_URI=mongodb+srv://<user>:<password>@<cluster>.mongodb.net/<dbname>

# JWT
JWT_SECRET=your_jwt_secret_key

# Google Gemini AI (comma-separated for rotation)
GEMINI_API_KEYS=key1,key2,key3

# Cloudinary
CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret

# Brevo (Email)
BREVO_API_KEY=your_brevo_api_key
BREVO_SENDER_EMAIL=noreply@yourdomain.com
BREVO_SENDER_NAME=MAJID

# Security
PASSWORD_PEPPER=your_pepper_string
```

---

## 📡 API Endpoints

### Authentication
| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/auth/signup` | Register new student |
| `POST` | `/api/auth/login` | Login with email & password |
| `GET` | `/api/auth/me` | Get current user profile |
| `PUT` | `/api/auth/profile` | Update user profile |
| `GET` | `/api/auth/platform-config` | Get platform configuration |
| `PUT` | `/api/auth/platform-config` | Update platform config (Admin) |

### Tests
| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/tests/boards` | List available boards |
| `GET` | `/api/tests/subjects/:board` | List subjects for a board |
| `GET` | `/api/tests/chapters/:board/:subject` | List chapters |
| `POST` | `/api/tests/start` | Start a new test |
| `POST` | `/api/tests/submit` | Submit test answers |
| `GET` | `/api/tests/results` | Get user's test history |
| `GET` | `/api/tests/result/:id` | Get specific test result |

### Admin
| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/admin/stats` | Platform statistics |
| `GET` | `/api/admin/users` | List all users |
| `GET` | `/api/admin/questions` | Question bank |
| `GET` | `/api/admin/ai-health` | AI system health |
| `GET` | `/api/admin/audit-logs` | Audit trail |
| `POST` | `/api/admin/broadcast` | Send broadcast notification |

### Subjective Evaluation
| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/subjective/upload` | Upload answer sheet |
| `GET` | `/api/subjective/submissions` | Get user submissions |
| `GET` | `/api/subjective/result/:id` | Get evaluation result |

---

## 🛡️ Security Measures

| Measure | Implementation |
|---------|---------------|
| **Password Hashing** | bcrypt with 12 salt rounds + secret pepper |
| **Authentication** | JWT tokens with configurable expiry |
| **CORS** | Strict origin whitelist (no wildcard) |
| **Rate Limiting** | 100 requests per 15-minute window |
| **Headers** | Helmet.js (CSP, HSTS, X-Frame-Options, etc.) |
| **Injection Prevention** | express-mongo-sanitize for NoSQL injection |
| **Input Validation** | Request body size limits (50MB) |
| **Proxy Trust** | Configured for Render/cloud deployments |
| **X-Powered-By** | Disabled (hides Express fingerprint) |

---

## 🤖 AI Pipeline Details

### Question Generation Flow
```
Admin triggers generation
        │
        ▼
GenerationJob created in MongoDB
        │
        ▼
Background Worker picks up job
        │
        ▼
Gemini AI generates MCQs
(board + subject + chapter + medium specific)
        │
        ▼
Deduplication check against existing questions
        │
        ▼
Questions saved to Question collection
        │
        ▼
Job marked complete
```

### Handwritten Answer Evaluation Flow
```
Student uploads PDF/Image
        │
        ▼
File uploaded to Cloudinary
        │
        ▼
PDF text extracted (OCR)
        │
        ▼
Gemini AI evaluates answers
(section-wise scoring + feedback)
        │
        ▼
Results saved to SubjectiveSubmission
        │
        ▼
Student receives detailed feedback
```

---

## 🧪 Testing

```bash
# Run the test suite
npm test

# Run with verbose output
npm run test:verbose
```

The test suite covers authentication, API endpoints, and core business logic with **27 test cases**.

---

## 🗺️ Roadmap

- [ ] Hindi medium support for all boards
- [ ] More boards (ICSE, Jharkhand Board, MP Board)
- [ ] Mobile app (React Native)
- [ ] Video solutions for questions
- [ ] Peer study groups
- [ ] Parent progress tracking dashboard
- [ ] Offline test mode
- [ ] Multi-language question generation

---

## 👨‍💻 Author

<p align="center">
  <strong>Md Salman Majid</strong><br />
  <em>Full-Stack Developer & Founder, MAJID EdTech</em>
</p>

<p align="center">
  <a href="https://github.com/mdsalman-st"><img src="https://img.shields.io/badge/GitHub-mdsalman--st-181717?style=for-the-badge&logo=github" alt="GitHub" /></a>
  <a href="https://youtube.com/@MAJID.EdTech"><img src="https://img.shields.io/badge/YouTube-MAJID.EdTech-FF0000?style=for-the-badge&logo=youtube" alt="YouTube" /></a>
  <a href="https://instagram.com/majid.edtech"><img src="https://img.shields.io/badge/Instagram-majid.edtech-E4405F?style=for-the-badge&logo=instagram&logoColor=white" alt="Instagram" /></a>
  <a href="mailto:majid.edtech@gmail.com"><img src="https://img.shields.io/badge/Email-majid.edtech-D14836?style=for-the-badge&logo=gmail&logoColor=white" alt="Email" /></a>
</p>

---

## 📄 License

This project is proprietary software. All rights reserved.  
© 2026 MAJID EdTech. Unauthorised reproduction or distribution is prohibited.

---

<p align="center">
  Made with ❤️ in India 🇮🇳
</p>
