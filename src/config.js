import { existsSync } from 'node:fs';

const envPath = new URL('../.env', import.meta.url);
if (existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath);
}

const number = (name, fallback) => {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export function validateTirionProfile(profile) {
  if (profile === 'claude_code') throw new Error('TIRION_PROVIDER_PROFILE=claude_code is forbidden by AGENTS.md');
  return profile;
}

export const config = Object.freeze({
  TARGET_REPO: process.env.TARGET_REPO || 'yadnyeshkolte/NodeGoat',
  TARGET_BRANCH: process.env.TARGET_BRANCH || 'master',
  TARGET_TEST_COMMAND: process.env.TARGET_TEST_COMMAND || '',
  SONAR_HOST_URL: process.env.SONAR_HOST_URL || 'https://sonarcloud.io',
  SONAR_TOKEN: process.env.SONAR_TOKEN || '',
  SONAR_ORGANIZATION: process.env.SONAR_ORGANIZATION || 'yadnyeshkolte',
  SONAR_TARGET_PROJECT_KEY: process.env.SONAR_TARGET_PROJECT_KEY || 'yadnyeshkolte_NodeGoat',
  GITHUB_TOKEN: process.env.GITHUB_TOKEN || '',
  REPORT_REPO: process.env.REPORT_REPO || 'yadnyeshkolte/lantern',
  OMEGA_LIVE_MODEL: process.env.OMEGA_LIVE_MODEL || '',
  OMEGA_LIVE_BASE_URL: process.env.OMEGA_LIVE_BASE_URL || '',
  OMEGA_LIVE_API_KEY: process.env.OMEGA_LIVE_API_KEY || '',
  DISCORD_WEBHOOK_URL: process.env.DISCORD_WEBHOOK_URL || '',
  REPORT_VOICE: process.env.REPORT_VOICE || 'en-US-AndrewNeural',
  REPORT_AT: process.env.REPORT_AT || '06:00',
  TZ: process.env.TZ || 'Asia/Kolkata',
  MAX_TIRION_RUNS_PER_SHIFT: number('MAX_TIRION_RUNS_PER_SHIFT', 10),
  MAX_TIRION_RUNS_PER_PATROL: number('MAX_TIRION_RUNS_PER_PATROL', 2),
  TIRION_PROVIDER_PROFILE: validateTirionProfile(process.env.TIRION_PROVIDER_PROFILE || 'openai_codex'),
  TIRION_MODEL: process.env.TIRION_MODEL || 'gpt-6.2-sol',
  TIRION_REASONING_EFFORT: process.env.TIRION_REASONING_EFFORT || 'high',
  TIRION_TIMEOUT_SECONDS: number('TIRION_TIMEOUT_SECONDS', 900),
  PATROL_INTERVAL_MINUTES: number('PATROL_INTERVAL_MINUTES', 30),
  HEARTBEAT_MINUTES: number('HEARTBEAT_MINUTES', 5),
});

export default config;
