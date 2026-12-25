const path = require('path');
const { createAuthStore } = require('./auth');
const { createEventBus } = require('./event-bus');
const { createMediaService } = require('./media');
const { createSessionStore } = require('./session-store');
const { createCompanionServer } = require('./server');
const { readJsonSetting } = require('./settings');
const { dataDirectory } = require('../database/data-dir');
const { getCompanionHub } = require('./hub');

function createDefaultAdapters(db, { runRegistry = null, status = null, runWorkflow = null, eventBus = null } = {}) {
  const { createWorkspaceAdapter } = require('./adapters/workspaces');
  const { createMessageAdapter } = require('./adapters/messages');
  const { createSceneAdapter } = require('./adapters/scene');
  const { createTurnAdapter } = require('./adapters/turns');
  const { RoleplaySystem } = require('../../../dist-main/main/features/narrative/roleplay-system');
  const worldChanges = require('../features/worldbuild/world-changes');
  const workflow = runWorkflow || require('../workflow-runner').runWorkflow;
  const roleplay = new RoleplaySystem(db);
  const { purgeDeadTurns } = require('../features/narrative/turn-ownership');
  const getNarrativeEntitySystem = () => {
    const { NarrativeEntitySystem } = require('../../../dist-main/main/features/narrative/narrative-entities');
    return new NarrativeEntitySystem(db);
  };
  return {
    workspaces: createWorkspaceAdapter(db, eventBus, roleplay),
    messages: createMessageAdapter({ db, runWorkflow: workflow, runRegistry, eventBus, getNarrativeEntitySystem, purgeDeadTurns }),
    scene: createSceneAdapter({ db, roleplay, eventBus }),
    turns: createTurnAdapter({ db, roleplay, worldChanges }),
    runs: runRegistry,
    status,
  };
}

async function startCompanionBridge({ db, staticDir = null, host = '127.0.0.1', port = 47343, adapters = null, runWorkflow = null, cancelGeneration = null, runRegistry: suppliedRunRegistry = null, status: suppliedStatus = null } = {}) {
  const enabled = readJsonSetting(db, 'companion.bridge.enabled', false);
  if (!enabled) return { enabled: false, close: async () => {} };
  const hub = getCompanionHub(db);
  const { eventBus, auth, sessionStore } = hub;
  const mediaService = createMediaService(db, dataDirectory());
  let runRegistry = suppliedRunRegistry;
  let status = suppliedStatus;
  if (!adapters) {
    const workflow = runWorkflow || require('../workflow-runner').runWorkflow;
    const cancel = cancelGeneration || require('../workflow-runner').cancelGeneration;
    if (!runRegistry) {
      runRegistry = hub.ensureRunRegistry({
        runWorkflow: workflow, cancelGeneration: cancel,
        cancelGenerationFor: require('../workflow-runner').cancelGenerationFor,
        getActiveGeneration: require('../workflow-runner').getActiveGeneration,
      });
    }
    if (!status) {
      status = hub.ensureStatus(runRegistry);
    }
  }
  const adapterSet = adapters || createDefaultAdapters(db, { runRegistry, status, runWorkflow, eventBus });
  const bindHost = String(readJsonSetting(db, 'companion.bridge.host', host) || '127.0.0.1').trim() || '127.0.0.1';
  const bindPort = Number(readJsonSetting(db, 'companion.bridge.port', port));
  if (!Number.isInteger(bindPort) || bindPort < 0 || bindPort > 65535) throw new Error('Companion bridge port must be between 0 and 65535.');
  const configuredOrigins = readJsonSetting(db, 'companion.bridge.origins', []);
  const allowedOrigins = Array.isArray(configuredOrigins) ? configuredOrigins.map(String) : [String(configuredOrigins)];
  const server = createCompanionServer({
    auth, sessionStore, eventBus, mediaService, db,
    staticDir: staticDir || path.join(__dirname, '../../../dist/companion'),
    adapters: adapterSet,
    allowedHosts: [bindHost],
    allowedOrigins,
  });
  await server.listen(bindPort, bindHost);
  const actualPort = server.server.address()?.port || bindPort;
  const bridge = { enabled: true, ...server, host: bindHost, port: actualPort, auth, sessionStore, eventBus, mediaService, runs: runRegistry, status };
  hub.setBridge(bridge);
  return bridge;
}

module.exports = { startCompanionBridge };
