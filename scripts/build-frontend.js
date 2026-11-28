const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'dist');
const pages = [
  'live_exam_workspace_locked_os',
  'post_exam_submission_integrity_audit',
  'secure_authentication_identity_verification',
  'student_dashboard_exam_readiness',
  'teacher_proctor_live_invigilation_console',
];

const config = {
  supabaseUrl: process.env.SUPABASE_URL || '',
  supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
  apiUrl: process.env.EXAMOS_API_URL || 'http://localhost:8080',
};

if (process.env.VERCEL && (!config.supabaseUrl || !config.supabaseAnonKey || !process.env.EXAMOS_API_URL)) {
  throw new Error('Set SUPABASE_URL, SUPABASE_ANON_KEY, and EXAMOS_API_URL in Vercel project settings.');
}

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });

for (const page of pages) {
  const destination = path.join(output, page);
  fs.cpSync(path.join(root, page), destination, { recursive: true });
  const htmlPath = path.join(destination, 'code.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const scripts = [
    '<script src="/assets/runtime-config.js"></script>',
    '<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>',
    '<script src="/assets/examos-client.js"></script>',
    '<script src="/assets/integrations.js"></script>',
  ].join('\n');
  fs.writeFileSync(htmlPath, html.replace('</body>', `${scripts}\n</body>`));
}

fs.cpSync(path.join(root, 'assets'), path.join(output, 'assets'), { recursive: true });
fs.writeFileSync(
  path.join(output, 'assets', 'runtime-config.js'),
  `window.EXAMOS_CONFIG = ${JSON.stringify(config)};\n`,
);