// Runs the API server (with auto-restart) and the Vite dev server together.
import {spawn} from 'node:child_process';
const procs = [
  spawn('npx', ['tsx', 'watch', '--clear-screen=false', 'src/server/index.ts'], {stdio: 'inherit', env: process.env}),
  spawn('npx', ['vite', '--clearScreen', 'false'], {stdio: 'inherit', env: process.env}),
];
const stop = () => { for (const p of procs) p.kill('SIGTERM'); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const p of procs) p.on('exit', (code) => { if (code) { console.error('A dev process exited with', code); stop(); } });
console.log('\n  Ultimate Video Editor → http://localhost:5173\n');
