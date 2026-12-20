import { writeMorningReport } from '../report/index.js';

export { writeMorningReport };
export default writeMorningReport;

if (process.argv[1] && new URL(import.meta.url).pathname === new URL(`file://${process.argv[1]}`).pathname) {
  const args = process.argv.slice(2);
  const value = (flag) => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : undefined; };
  const shiftId = value('--shift');
  if (!shiftId) {
    console.error('Usage: node src/agents/clerk.js --shift <id> [--since <iso>] [--no-publish]');
    process.exitCode = 2;
  } else {
    const now = new Date();
    writeMorningReport({ shiftId, startedAt: value('--since'), endedAt: now, now, publish: !args.includes('--no-publish') })
      .then((result) => console.log(JSON.stringify(result)))
      .catch((error) => { console.error(error.message); process.exitCode = 1; });
  }
}
