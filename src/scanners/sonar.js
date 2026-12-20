import { config } from '../config.js';

async function search(path, params, { host = config.SONAR_HOST_URL, token = config.SONAR_TOKEN, fetchImpl = fetch, pageSize = 500 } = {}) {
  if (!token) throw new Error('SONAR_TOKEN is not configured');
  const results = [];
  let page = 1;
  while (true) {
    const url = new URL(path, host);
    for (const [key, value] of Object.entries({ ...params, p: page, ps: pageSize })) url.searchParams.set(key, value);
    const response = await fetchImpl(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
    if (!response.ok) throw new Error(`SonarQube request failed (${response.status})`);
    const body = await response.json();
    const items = body.issues ?? body.hotspots ?? [];
    results.push(...items);
    const paging = body.paging;
    if (paging ? paging.pageIndex * paging.pageSize >= paging.total : items.length < pageSize) break;
    page += 1;
  }
  return results;
}

export async function scanSonar(projectKey, options = {}) {
  const [issues, hotspots] = await Promise.all([
    search('/api/issues/search', { componentKeys: projectKey, types: 'VULNERABILITY', resolved: 'false' }, options),
    search('/api/hotspots/search', { projectKey, status: 'TO_REVIEW' }, options),
  ]);
  return [...issues.map((issue) => ({ ...issue, sonarKind: 'issue' })), ...hotspots.map((hotspot) => ({ ...hotspot, sonarKind: 'hotspot' }))];
}

export { search as searchSonar };
