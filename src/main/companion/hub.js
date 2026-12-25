const { createAuthStore } = require('./auth');
const { createEventBus } = require('./event-bus');
const { createSessionStore } = require('./session-store');
const { readJsonSetting, writeJsonSetting } = require('./settings');

let singleton = null;

const GENERATION_STATES = {
  'generation.started': 'generating', 'generation.token': 'generating',
  'generation.progress': 'generating', 'generation.completed': 'complete',
  'generation.failed': 'failed', 'generation.cancelled': 'cancelled',
  'run.error': 'failed', 'run.overflow': 'overflow',
};

function rendererNotifications(event) {
  const notifications = [];
  if (event.type === 'session.changed') {
    notifications.push({ channel: 'companion:session:changed', payload: event.data });
  }
  if (event.type === 'workspace.changed') {
    notifications.push({
      channel: 'companion:messages:changed',
      payload: {
        workspaceId: event.workspaceId,
        experienceMode: event.data?.experienceMode,
        enabled: event.data?.experienceMode === 'roleplay',
      },
    });
    notifications.push({ channel: 'roleplay-resource-changes', payload: { workspaceId: event.workspaceId, changes: [] } });
  }
  if (event.type === 'messages.changed') {
    notifications.push({
      channel: 'companion:messages:changed',
      payload: { ...event.data, workspaceId: event.workspaceId },
    });
  }
  if (event.data?.source === 'desktop') return notifications;
  const state = GENERATION_STATES[event.type];
  if (state) {
    const progress = state === 'generating' && ['generation.token', 'generation.progress'].includes(event.type) ? {
      ...(event.data?.progress && typeof event.data.progress === 'object' ? event.data.progress : {}),
      ...(event.data?.step !== undefined ? { step: event.data.step } : {}),
      ...(event.data?.totalSteps !== undefined ? { totalSteps: event.data.totalSteps } : {}),
      ...(event.data?.profileName ? { profileName: event.data.profileName } : {}),
      ...(event.data?.status ? { status: event.data.status } : {}),
    } : undefined;
    const error = state === 'failed' ? event.data?.error || {
      message: event.data?.message || event.data?.errorMessage || 'Generation failed.',
      ...(event.data?.code ? { code: event.data.code } : {}),
    } : undefined;
    notifications.push({
      channel: 'companion:generation:changed',
      payload: {
        ...event.data, workspaceId: event.workspaceId, chatId: event.workspaceId,
        thread: event.data?.thread, runId: event.runId, state,
        ...(progress ? { progress } : {}), ...(error ? { error } : {}),
      },
    });
  }
  if (event.type === 'generation.started') {
    notifications.push({
      channel: 'companion:messages:changed',
      payload: { workspaceId: event.workspaceId, thread: event.data?.thread, messageId: event.data?.messageId },
    });
  }
  if (['scene.changed', 'changes.changed', 'narrative.status', 'generation.completed', 'generation.failed', 'generation.cancelled'].includes(event.type)) {
    const changes = event.type === 'changes.changed'
      ? event.data?.changes || []
      : event.data?.change ? [event.data.change] : [];
    notifications.push({
      channel: 'roleplay-resource-changes',
      payload: { workspaceId: event.workspaceId, changes },
    });
  }
  return notifications;
}

function createCompanionHub(db) {
  let eventBus = createEventBus();
  const auth = createAuthStore(db);
  let sessionStore = null;
  const hub = { db, eventBus, auth, sessionStore: null, bridge: null, runRegistry: null, status: null, ipcRegistered: false };

  // Desktop and browser-originated generations share one registry. Create it
  // lazily so the bridge can also be disabled without losing run tracking.
  hub.ensureRunRegistry = (options = {}) => {
    if (!hub.runRegistry) {
      const workflow = require('../workflow-runner');
      const { createRunRegistry } = require('./runs');
      hub.runRegistry = createRunRegistry({
        db, eventBus,
        runWorkflow: options.runWorkflow || workflow.runWorkflow,
        cancelGeneration: options.cancelGeneration || workflow.cancelGeneration,
        cancelGenerationFor: options.cancelGenerationFor || workflow.cancelGenerationFor,
        getActiveGeneration: options.getActiveGeneration || workflow.getActiveGeneration,
      });
    }
    return hub.runRegistry;
  };
  hub.ensureStatus = (runRegistry = null) => {
    if (!hub.status) {
      const { createStatusService } = require('./status');
      hub.status = createStatusService({ db, runRegistry: runRegistry || hub.ensureRunRegistry() });
    }
    return hub.status;
  };

  function broadcast(event) {
    const notifications = rendererNotifications(event);
    if (!notifications.length) return;
    const { BrowserWindow } = require('electron');
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed()) continue;
      for (const notification of notifications) window.webContents.send(notification.channel, notification.payload);
    }
  }
  let unsubscribeBroadcast = eventBus.subscribe(broadcast);
  sessionStore = createSessionStore(db, eventBus);
  hub.sessionStore = sessionStore;
  hub.resetEvents = () => {
    unsubscribeBroadcast();
    eventBus = createEventBus();
    hub.eventBus = eventBus;
    unsubscribeBroadcast = eventBus.subscribe(broadcast);
    sessionStore = createSessionStore(db, eventBus);
    hub.sessionStore = sessionStore;
    hub.runRegistry?.setEventBus?.(eventBus);
  };
  let restartPromise = null;
  hub.restartBridge = () => {
    if (restartPromise) return restartPromise;
    restartPromise = (async () => {
      if (!hub.bridge) return;
      const runRegistry = hub.bridge.runs || hub.runRegistry;
      const status = hub.bridge.status || hub.status;
      hub.runRegistry = runRegistry;
      hub.status = status;
      hub.runRegistry?.flush?.();
      await hub.bridge.close();
      hub.bridge = null;
      hub.resetEvents();
      const { startCompanionBridge } = require('./index');
      try {
        hub.bridge = await startCompanionBridge({ db, runRegistry, status });
      } catch (error) {
        writeJsonSetting(db, 'companion.bridge.enabled', false);
        throw error;
      }
    })().finally(() => { restartPromise = null; });
    return restartPromise;
  };

  hub.setBridge = bridge => {
    hub.bridge = bridge;
    if (bridge?.runs) hub.runRegistry = bridge.runs;
    if (bridge?.status) hub.status = bridge.status;
  };
  hub.notifySceneChanged = (workspaceId, scene) => {
    const key = `companion.sceneRevision:${workspaceId}`;
    const revision = Number(readJsonSetting(db, key, 1)) + 1;
    writeJsonSetting(db, key, revision);
    hub.eventBus.publish({
      type: 'scene.changed', workspaceId, revision,
      data: { scene: { ...scene, revision }, source: 'desktop' },
    });
    return revision;
  };
  hub.setEnabled = async enabled => {
    if (restartPromise) await restartPromise.catch(() => {});
    writeJsonSetting(db, 'companion.bridge.enabled', Boolean(enabled));
    if (!enabled) {
      auth.clearPairingCodes();
      hub.runRegistry = hub.bridge?.runs || hub.runRegistry;
      hub.status = hub.bridge?.status || hub.status;
      hub.runRegistry?.flush?.();
      try { await hub.bridge?.close(); }
      finally {
        hub.bridge = null;
        hub.resetEvents();
      }
      return { success: true, enabled: false };
    }
    if (!hub.bridge) {
      const { startCompanionBridge } = require('./index');
      try {
        hub.bridge = await startCompanionBridge({ db, runRegistry: hub.runRegistry, status: hub.status });
      } catch (error) {
        writeJsonSetting(db, 'companion.bridge.enabled', false);
        hub.bridge = null;
        throw error;
      }
    }
    return { success: true, enabled: true };
  };
  hub.registerIpc = ipcMain => {
    if (hub.ipcRegistered) return;
    hub.ipcRegistered = true;
    ipcMain.handle('companion:session:set', async (event, input) => sessionStore.setSession(input, 'desktop'));
    ipcMain.handle('companion:session:get', async () => sessionStore.getSession());
    ipcMain.handle('companion:get-settings', async () => ({
      enabled: readJsonSetting(db, 'companion.bridge.enabled', false),
      host: readJsonSetting(db, 'companion.bridge.host', '127.0.0.1'),
      port: readJsonSetting(db, 'companion.bridge.port', 47343), devices: auth.listDevices(),
    }));
    ipcMain.handle('companion:set-bind', async (event, { host, port } = {}) => {
      const nextPort = Number(port);
      if (!Number.isInteger(nextPort) || nextPort < 0 || nextPort > 65535) throw new Error('Companion bridge port must be between 0 and 65535.');
      writeJsonSetting(db, 'companion.bridge.host', String(host || '127.0.0.1').trim() || '127.0.0.1');
      writeJsonSetting(db, 'companion.bridge.port', nextPort);
      if (hub.bridge) await hub.restartBridge();
      return { success: true };
    });
    ipcMain.handle('companion:set-enabled', async (event, enabled) => hub.setEnabled(Boolean(enabled)));
    ipcMain.handle('companion:pair', async () => ({ pairingCode: auth.createPairingCode() }));
    ipcMain.handle('companion:list-devices', async () => auth.listDevices());
    ipcMain.handle('companion:rotate-device', async (event, { deviceId, token } = {}) => {
      const result = token ? auth.rotateDevice(deviceId, token) : { pairingCode: auth.createPairingCode() };
      if (result && !result.pairingCode) hub.bridge?.closeDevice?.(deviceId);
      return result;
    });
    ipcMain.handle('companion:revoke-device', async (event, { deviceId, token } = {}) => {
      const revoked = token ? auth.revokeDevice(deviceId, token) : auth.revokeDeviceById(deviceId);
      if (revoked) hub.bridge?.closeDevice?.(deviceId);
      return revoked;
    });
  };
  return hub;
}

function getCompanionHub(db) {
  if (!singleton || singleton.db !== db) singleton = createCompanionHub(db);
  return singleton;
}

module.exports = { createCompanionHub, getCompanionHub, rendererNotifications };
