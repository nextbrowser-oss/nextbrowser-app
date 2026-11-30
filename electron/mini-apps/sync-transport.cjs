// All destinations and credentials are selected by the desktop operator.
const fs = require('node:fs/promises');
const path = require('node:path');
async function requestSync(
  { owner, space, provider, appId, publication, collection = 'documents' },
  method,
  body,
  active,
  runtimeBackendEndpoint,
  userData,
) {
  let base, token;
  if (provider === 'nextbrowser') {
    const runtime = await runtimeBackendEndpoint();
    base = runtime.baseURL;
    token = runtime.apiKey;
  } else {
    const registry = JSON.parse(
      await fs.readFile(
        path.join(userData, 'mini-app-sync-providers.json'),
        'utf8',
      ),
    );
    const entry =
      Array.isArray(registry) &&
      registry.find(
        (r) => r.id === provider && r.owner === owner && r.space === space,
      );
    if (
      !entry ||
      !/^NEXTBROWSER_SYNC_TOKEN_[A-Z0-9_]{1,64}$/.test(entry.tokenEnv)
    )
      throw Error('Provider connection unavailable.');
    base = entry.origin;
    token = process.env[entry.tokenEnv];
  }
  const origin = new URL(base);
  if (
    origin.protocol !== 'https:' ||
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash ||
    origin.pathname !== '/' ||
    !token ||
    !active()
  )
    throw Error('Secure sync connection unavailable.');
  const suffix = collection === 'documents' ? '' : '/collections/' + collection;
  const response = await fetch(
    new URL('/v1/mini-app-sync/' + space + suffix, origin),
    {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        authorization: 'Bearer ' + token,
        'X-Nextbrowser-Account': owner.slice(8),
        ...(publication && provider === 'nextbrowser'
          ? {
              'X-Nextbrowser-App': appId,
              'X-Nextbrowser-Publication': publication,
            }
          : {}),
        'content-type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  );
  if (!active()) {
    await response.body?.cancel();
    throw Error('Session changed.');
  }
  if (!response.ok) {
    await response.body?.cancel();
    return {
      status: response.status,
      retryAfter: Number(response.headers.get('Retry-After')),
    };
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 3 * 1024 * 1024)
      throw Error('Sync provider response exceeds the limit.');
    chunks.push(chunk);
  }
  return {
    status: response.status,
    value: JSON.parse(Buffer.concat(chunks).toString('utf8')),
  };
}
module.exports = { requestSync };
