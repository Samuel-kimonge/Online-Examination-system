# ExamOS

Five static ExamOS screens served by Vercel, a C++17 HTTP API, and Supabase Auth/Postgres. The API forwards a small allowlisted set of operations to Supabase and passes the user's access token through; Supabase RLS is the authorization boundary. Never configure a Supabase `service_role` key in this application.

## Local API

Requirements: CMake 3.20+, a C++17 compiler, OpenSSL development headers, `libcpp-httplib-dev`, and `nlohmann-json3-dev`.

```sh
cp .env.example .env
cmake -S backend -B backend/build -DCMAKE_BUILD_TYPE=Release
cmake --build backend/build --parallel
set -a; . ./.env; set +a
./backend/build/examos-api
```

The health endpoint is `http://localhost:8080/health`. API requests require a Supabase bearer access token.

## Supabase setup

1. Create a Supabase project and configure email/password or the institution's preferred Auth provider.
2. Apply `supabase/migrations/202611280001_exam_platform.sql` using the Supabase CLI or SQL editor.
3. Seed exams, questions, enrollments, and proctor assignments as an administrator. Keep answer keys in `exam_answer_keys`; that table is intentionally not exposed to authenticated clients.
4. Create proctor profiles/assignments using an administrative process. Public signup always creates a student profile.

## Deployment

Deploy this repository's static screens to Vercel. Deploy `backend/Dockerfile` as a container service (for example, Render, Fly.io, or Cloud Run), then set `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `ALLOWED_ORIGINS` on that service. Add the deployed API origin to the frontend's API configuration when wiring the screens. Vercel serves the UI but does not host this C++ HTTP server as a standard Vercel Function.

For the Vercel project, set `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `EXAMOS_API_URL` as build environment variables. The build script copies the screens to `dist/` and generates the browser runtime config. The anon key is public by design; RLS is mandatory. The student login, exam launch, question load, answer autosave, submission, and receipt screens use the shared browser client.

Before production, wire the static prototype controls to Supabase Auth and these endpoints, replace sample identities and telemetry, configure institutional identity verification, and test the policies with student/proctor accounts. Browser-side lockdown and biometric claims in the mockups are not security controls.

## API routes

- `GET /api/exams`
- `POST /api/sessions` with `{ "exam_id": "..." }`
- `PUT /api/sessions/{session_id}/answers/{question_id}` with `{ "response": ... }`
- `POST /api/sessions/{session_id}/submit`
- `GET /api/sessions/{session_id}/receipt`
- `GET /api/proctor/sessions`
- `POST /api/proctor/events` with `{ "session_id": "...", "event_type": "warning", "details": {} }`# Online-Examination-system
