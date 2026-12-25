const Ajv = require('ajv');

const API_VERSION = 'v1';
const CONTRACT_VERSION = '1.0.0';
const EVENT_TYPES = [
  'session.changed',
  'workspace.changed',
  'preferences.changed',
  'messages.changed',
  'generation.started',
  'generation.progress',
  'generation.token',
  'generation.completed',
  'generation.failed',
  'generation.cancelled',
  'narrative.status',
  'scene.changed',
  'changes.changed',
  'run.error',
  'run.overflow',
  'resync',
];

const object = (properties = {}, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: true,
});
const string = () => ({ type: 'string' });
const id = () => ({ type: 'string', minLength: 1 });
const ids = () => ({ type: 'array', items: id(), uniqueItems: true });
const cursor = () => ({ type: 'string' });
const limit = () => ({ type: 'integer', minimum: 1, maximum: 100 });
const empty = () => object();
const page = () => object({ cursor: cursor(), limit: limit() });
const thread = () => ({ type: 'string', enum: ['chat', 'roleplay'] });
const area = () => ({
  type: 'string',
  enum: ['chat', 'roleplay', 'writing', 'worldbuild', 'memory', 'files', 'configuration'],
});

const routeSchemas = {
  health: empty,
  capabilities: empty,
  preferences: empty,
  session: () => object({
    workspaceId: id(), area: area(), thread: thread(),
    expectedRevision: { type: 'integer', minimum: 0 },
    idempotencyKey: string(),
  }, ['workspaceId', 'area', 'thread']),
  pair: () => object({ code: id(), deviceName: string() }, ['code']),
  devices: empty,
  deviceRotate: empty,
  deviceRevoke: empty,
  workspaces: page,
  workspace: empty,
  experienceMode: () => object({ mode: { type: 'string', enum: ['standard', 'roleplay'] } }, ['mode']),
  targets: empty,
  messages: () => object({ thread: thread(), before: cursor(), limit: limit() }, ['thread']),
  sendMessage: () => object({
    thread: thread(), content: { type: 'string', minLength: 1 }, targetId: id(),
    historyEdit: object({ messageId: id(), content: string() }, ['messageId', 'content']),
    regenerateMessageId: id(), idempotencyKey: string(),
  }, ['thread', 'content', 'targetId']),
  deleteMessage: () => object({
    expectedRevision: { type: 'integer', minimum: 0 }, idempotencyKey: string(),
    deleteAttachedFilesFromMemory: { type: 'boolean' },
  }),
  revertMessage: () => object({
    expectedRevision: { type: 'integer', minimum: 0 }, idempotencyKey: string(),
  }),
  moveMessages: () => object({
    messageIds: ids(), toThread: thread(), rebuildMixed: { type: 'boolean' }, profileId: id(),
    expectedRevision: { type: 'integer', minimum: 0 }, idempotencyKey: string(),
  }, ['messageIds', 'toThread']),
  planMove: () => object({ messageIds: ids(), toThread: thread() }, ['messageIds', 'toThread']),
  updateMessage: () => object({
    content: string(), excluded: { type: 'boolean' }, activeIndex: { type: 'integer', minimum: 0 },
    messageIds: ids(), expectedRevision: { type: 'integer', minimum: 0 }, idempotencyKey: string(),
  }),
  excludeMessages: () => object({
    messageIds: ids(), excluded: { type: 'boolean' }, expectedRevision: { type: 'integer', minimum: 0 }, idempotencyKey: string(),
  }, ['messageIds', 'excluded']),
  switchAlternative: () => object({
    activeIndex: { type: 'integer', minimum: 0 }, expectedRevision: { type: 'integer', minimum: 0 }, idempotencyKey: string(),
  }, ['activeIndex']),
  archiveMessages: () => object({
    thread: thread(), messageIds: ids(), excludedMessageIds: ids(), customTitle: string(), profileId: id(),
  }, ['thread']),
  cancelRun: empty,
  run: empty,
  status: empty,
  scene: empty,
  patchScene: () => object({
    expectedRevision: { type: 'integer', minimum: 0 },
    patch: object({
      locationId: { type: ['string', 'null'] },
      participantIds: ids(), possibleObserverIds: ids(), nearbyIds: ids(), objectIds: ids(),
    }),
    idempotencyKey: string(),
  }, ['patch']),
  characters: () => object({ q: string() }),
  locations: () => object({ q: string(), cursor: cursor(), limit: limit() }),
  turns: page,
  changes: () => object({
    cursor: cursor(), limit: limit(),
    status: { type: 'string', enum: ['pending', 'proposed', 'conflicting', 'applied', 'rejected'] },
  }),
  events: empty,
  media: empty,
  error: () => object({
    error: object({
      code: id(), message: string(), retryable: { type: 'boolean' }, details: object(),
    }, ['code', 'message', 'retryable']),
  }, ['error']),
};

// Query values arrive as strings. A separate coercing Ajv instance keeps body
// validation strict while allowing the normal HTTP `limit=50` representation.
const querySchemas = {
  workspaces: page,
  messages: () => object({ thread: thread(), before: cursor(), limit: limit() }, ['thread']),
  characters: () => object({ q: string(), cursor: cursor(), limit: limit() }),
  locations: () => object({ q: string(), cursor: cursor(), limit: limit() }),
  turns: page,
  status: () => object({ thread: thread() }),
  changes: () => object({
    cursor: cursor(), limit: limit(),
    status: { type: 'string', enum: ['pending', 'proposed', 'conflicting', 'applied', 'rejected'] },
  }),
};

const ajv = new Ajv({ allErrors: true, strict: false });
const queryAjv = new Ajv({ allErrors: true, strict: false, coerceTypes: true });
const validators = new Map();
const queryValidators = new Map();
function validatorFor(route) {
  if (!validators.has(route)) {
    const factory = routeSchemas[route];
    if (!factory) return null;
    validators.set(route, ajv.compile(factory()));
  }
  return validators.get(route);
}

function result(validate, value) {
  if (validate(value)) return { success: true, value };
  return { success: false, errors: validate.errors || [] };
}

function validateRequest(route, body) {
  const validate = validatorFor(route);
  if (!validate) return { success: false, errors: [{ message: `Unknown route: ${route}` }] };
  return result(validate, body);
}

function validateQuery(route, query) {
  const factory = querySchemas[route];
  if (!factory) return { success: true };
  if (!queryValidators.has(route)) queryValidators.set(route, queryAjv.compile(factory()));
  return result(queryValidators.get(route), query || {});
}

const eventSchema = ajv.compile(object({
  id: id(), epoch: id(), type: { type: 'string', enum: EVENT_TYPES },
  workspaceId: id(), runId: id(), revision: { type: 'integer', minimum: 0 },
  timestamp: {
    type: 'string',
    pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{3})?Z$',
  },
  data: object(),
}, ['id', 'epoch', 'type', 'workspaceId', 'revision', 'timestamp', 'data']));
const resyncSchema = ajv.compile(object({
  epoch: id(), type: { type: 'string', const: 'resync' }, data: object(),
}, ['epoch', 'type', 'data']));

function validateEvent(event) {
  if (event?.type === 'resync') return result(resyncSchema, event);
  return result(eventSchema, event);
}

module.exports = {
  API_VERSION,
  CONTRACT_VERSION,
  EVENT_TYPES,
  ROUTE_NAMES: Object.keys(routeSchemas),
  validateRequest,
  validateQuery,
  validateEvent,
};
