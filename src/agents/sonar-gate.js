const pollLimitMs = 20 * 60_000;

class TransientSonarError extends Error {}

async function sonarJson(url, { fetchImpl, headers, deadline, pending = false }) {
  const signal = AbortSignal.timeout(Math.max(1, Math.min(15_000, deadline - Date.now())));
  let response;
  try { response = await fetchImpl(url, { headers, signal }); }
  catch (error) {
    const timedOut = signal.aborted || ['TimeoutError', 'AbortError'].includes(error?.name);
    throw new TransientSonarError(timedOut ? 'SonarQube request timed out' : 'SonarQube network error');
  }
  const { status } = response;
  if (status === 401 || status === 403) throw new Error(`SonarQube authorization failed (HTTP ${status}); check the token and project permissions`);
  if (status === 429 || status >= 500 && status <= 599) throw new TransientSonarError(`SonarQube returned HTTP ${status}`);
  if (pending && status === 404) return null;
  if (!response.ok) throw new Error(`SonarQube returned HTTP ${status}`);
  try { return await response.json(); }
  catch (error) {
    if (error instanceof SyntaxError) throw new Error('SonarQube returned invalid JSON');
    throw new TransientSonarError(signal.aborted ? 'SonarQube request timed out' : 'SonarQube response was interrupted');
  }
}

function sonarUrl(config, endpoint, query) {
  const origin = config.SONAR_HOST_URL.replace(/\/$/, '');
  const url = new URL(`${origin}/api/${endpoint}`);
  url.search = new URLSearchParams(query);
  return url;
}

async function readGate(config, pr, head, request) {
  const project = config.SONAR_TARGET_PROJECT_KEY;
  const pullRequest = String(pr.number);
  const list = await request(sonarUrl(config, 'project_pull_requests/list', { project }), true);
  if (!list?.pullRequests?.some((entry) => String(entry.key) === pullRequest && entry.commit?.sha === head)) return null;
  const result = await request(sonarUrl(config, 'qualitygates/project_status', { projectKey: project, pullRequest }), true);
  if (result?.projectStatus?.status === 'OK') return { status: 'OK' };
  if (result?.projectStatus?.status !== 'ERROR') return null;
  const data = await request(sonarUrl(config, 'issues/search', { componentKeys: project, pullRequest, resolved: 'false' }));
  const issues = (data.issues ?? []).map(({ rule, message, component, line }) => ({
    rule, message, component: component?.replace(`${project}:`, '') ?? component, line,
  }));
  return { status: 'ERROR', issues };
}

export async function pollGate({ config, fetchImpl, sleep, pr, head, fingerprint, log }) {
  const headers = { Authorization: `Bearer ${config.SONAR_TOKEN}` };
  const deadline = Date.now() + pollLimitMs;
  const request = (url, pending) => {
    if (Date.now() >= deadline) throw new TransientSonarError('SonarQube polling deadline reached');
    return sonarJson(url, { fetchImpl, headers, deadline, pending });
  };
  let backoff = 5000;
  while (Date.now() < deadline) {
    let wait = 30_000;
    try {
      const gate = await readGate(config, pr, head, request);
      if (gate) return gate;
      backoff = 5000;
    } catch (error) {
      if (!(error instanceof TransientSonarError)) throw error;
      wait = Math.min(backoff, Math.max(0, deadline - Date.now()));
      await log({ event: 'gate-retry', fingerprint, data: { reason: error.message, delayMs: wait } });
      backoff = Math.min(backoff * 2, 15_000);
    }
    const remaining = deadline - Date.now();
    if (remaining > 0) await sleep(Math.min(wait, remaining));
  }
  return null;
}
