// Starts the Firebase emulators, runs the tests that need them, and stops them again: npm run test:online
// The database emulator is a Java program and needs version 21 or newer. JAVA_HOME says where that is.
import { spawn } from 'node:child_process';
import { delimiter, join } from 'node:path';

const { JAVA_HOME } = process.env;
const path = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
const env = { ...process.env, ...(JAVA_HOME ? { [path]: join(JAVA_HOME, 'bin') + delimiter + process.env[path] } : {}) };
const tests = `npx vitest run --config vitest.online.config.ts ${process.argv.slice(2).join(' ')}`.trim();
spawn(`npx --yes firebase-tools@latest emulators:exec --project demo-openlabanda --only auth,database "${tests}"`, { env, shell: true, stdio: 'inherit' })
  .on('exit', (code) => { process.exitCode = code ?? 1; });
