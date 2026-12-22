const severity = { BLOCKER: 0, CRITICAL: 1, MAJOR: 2 };
export const rankFinding = (a, b) => (severity[a.severity] ?? 3) - (severity[b.severity] ?? 3);
