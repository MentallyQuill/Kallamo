function sendJson(res, status, body) {
  if (res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function sendError(res, status, code, message, retryable = false, details) {
  sendJson(res, status, { error: { code, message, retryable, ...(details ? { details } : {}) } });
}

async function readJsonBody(req, maxBytes = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      const error = new Error('Request body too large');
      error.status = 413;
      error.code = 'payload_too_large';
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('Invalid JSON body');
    error.status = 400;
    error.code = 'invalid_json';
    throw error;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const error = new Error('JSON body must be an object');
    error.status = 400;
    error.code = 'invalid_body';
    throw error;
  }
  return parsed;
}

function createRouter() {
  const routes = [];
  function register(method, pattern, handler) {
    const keys = [];
    const source = pattern.split('/').map(segment => {
      if (segment.startsWith(':')) {
        keys.push(segment.slice(1));
        return '([^/]+)';
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }).join('/');
    routes.push({ method, pattern, handler, keys, regex: new RegExp(`^${source}/?$`) });
  }

  function match(method, pathname) {
    for (const route of routes) {
      if (route.method !== method) continue;
      const match = route.regex.exec(pathname);
      if (!match) continue;
      let params;
      try {
        params = Object.fromEntries(route.keys.map((key, index) => [key, decodeURIComponent(match[index + 1])]));
      } catch {
        const error = new Error('Invalid path parameter');
        error.status = 400;
        error.code = 'invalid_path';
        throw error;
      }
      return { route, params };
    }
    return null;
  }

  async function handle(req, res, url = new URL(req.url, 'http://localhost'), matched = match(req.method, url.pathname)) {
    if (!matched) return false;
    let body = {};
    if (['POST', 'PATCH', 'PUT'].includes(req.method)) body = await readJsonBody(req);
    const contract = contractFor(req.method, matched.route.pattern);
    if (contract) {
      const { validateRequest } = require('../../shared/companion/contracts');
      const validation = validateRequest(contract, body);
      if (!validation.success) return sendError(res, 400, 'invalid_request', 'The request body is invalid.', false, validation.errors), true;
    }
    const query = Object.fromEntries(url.searchParams.entries());
    const queryContract = queryContractFor(req.method, matched.route.pattern);
    if (queryContract) {
      const { validateQuery } = require('../../shared/companion/contracts');
      const validation = validateQuery(queryContract, query);
      if (!validation.success) return sendError(res, 400, 'invalid_query', 'The request query is invalid.', false, validation.errors), true;
    }
    const result = await matched.route.handler({
      req, res, params: matched.params,
      query, body,
    });
    if (!res.writableEnded && result !== undefined) {
      if (result?.status && result?.body) sendJson(res, result.status, result.body);
      else sendJson(res, 200, result);
    }
    return true;
  }

  return { register, match, handle, routes };
}

function contractFor(method, pattern) {
  if (method === 'POST' && pattern === '/api/v1/session') return 'session';
  if (method === 'POST' && pattern === '/api/v1/pair') return 'pair';
  if (method === 'POST' && pattern.endsWith('/experience-mode')) return 'experienceMode';
  if (method === 'POST' && pattern.endsWith('/messages')) return 'sendMessage';
  if (method === 'POST' && pattern.endsWith('/messages/:messageId/delete')) return 'deleteMessage';
  if (method === 'POST' && pattern.endsWith('/messages/:messageId/revert')) return 'revertMessage';
  if (method === 'POST' && pattern.endsWith('/messages/move/plan')) return 'planMove';
  if (method === 'POST' && pattern.endsWith('/messages/move')) return 'moveMessages';
  if (method === 'POST' && pattern.endsWith('/archive')) return 'archiveMessages';
  if (method === 'PATCH' && pattern.endsWith('/messages/:messageId')) return 'updateMessage';
  if (method === 'PATCH' && pattern.endsWith('/scene')) return 'patchScene';
  if (method === 'POST' && /\/runs\/[^/]+\/cancel$/.test(pattern)) return 'cancelRun';
  return null;
}

function queryContractFor(method, pattern) {
  if (method !== 'GET') return null;
  if (pattern === '/api/v1/workspaces') return 'workspaces';
  if (pattern.endsWith('/messages')) return 'messages';
  if (pattern.endsWith('/characters')) return 'characters';
  if (pattern.endsWith('/locations')) return 'locations';
  if (pattern.endsWith('/turns')) return 'turns';
  if (pattern.endsWith('/changes')) return 'changes';
  if (pattern.endsWith('/status')) return 'status';
  return null;
}

module.exports = { createRouter, sendJson, sendError, readJsonBody, contractFor, queryContractFor };
