const { createHash, randomBytes, randomUUID } = require('crypto');
const { readJsonSetting, writeJsonSetting } = require('./settings');

const DEVICES_KEY = 'companion.devices';
const PAIRING_TTL_MS = 5 * 60 * 1000;
const LAST_USED_INTERVAL_MS = 60_000;
const hashToken = token => createHash('sha256').update(token).digest('hex');
const publicDevice = device => ({
  deviceId: device.id,
  name: device.name,
  createdAt: device.createdAt,
  lastUsedAt: device.lastUsedAt,
  revokedAt: device.revokedAt || null,
});

function createAuthStore(db) {
  const pairingCodes = new Map();
  const readDevices = () => readJsonSetting(db, DEVICES_KEY, []);
  const writeDevices = devices => writeJsonSetting(db, DEVICES_KEY, devices);

  function createPairingCode(code = randomBytes(6).toString('hex').toUpperCase()) {
    code = String(code).toUpperCase();
    const now = Date.now();
    // Supersede codes no longer shown on the desktop.
    pairingCodes.clear();
    pairingCodes.set(code, now + PAIRING_TTL_MS);
    return code;
  }

  function pair(code, deviceName = 'Companion') {
    code = String(code || '').toUpperCase();
    const expiresAt = pairingCodes.get(code);
    pairingCodes.delete(code);
    if (!expiresAt || expiresAt <= Date.now()) return null;
    const device = {
      id: randomUUID(),
      name: String(deviceName || 'Companion').slice(0, 100),
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      revokedAt: null,
    };
    const token = randomBytes(32).toString('base64url');
    device.tokenHash = hashToken(token);
    writeDevices([...readDevices(), device]);
    return { deviceId: device.id, token };
  }

  function authorize(token) {
    if (!token) return null;
    const tokenHash = hashToken(token);
    const devices = readDevices();
    const device = devices.find(candidate => candidate.tokenHash === tokenHash && !candidate.revokedAt);
    if (!device) return null;
    // Always read current credentials. Only the activity timestamp is throttled.
    const lastUsed = Date.parse(device.lastUsedAt);
    const now = Date.now();
    if (!Number.isFinite(lastUsed) || now < lastUsed || now - lastUsed >= LAST_USED_INTERVAL_MS) {
      device.lastUsedAt = new Date(now).toISOString();
      writeDevices(devices);
    }
    return publicDevice(device);
  }

  function rotateDevice(deviceId, token) {
    const devices = readDevices();
    const device = devices.find(candidate => candidate.id === deviceId && !candidate.revokedAt);
    if (!device || device.tokenHash !== hashToken(token)) return null;
    const nextToken = randomBytes(32).toString('base64url');
    device.tokenHash = hashToken(nextToken);
    device.lastUsedAt = new Date().toISOString();
    writeDevices(devices);
    return { deviceId: device.id, token: nextToken };
  }

  function revokeDevice(deviceId, token) {
    const devices = readDevices();
    const device = devices.find(candidate => candidate.id === deviceId && !candidate.revokedAt);
    if (!device || device.tokenHash !== hashToken(token)) return false;
    device.revokedAt = new Date().toISOString();
    writeDevices(devices);
    return true;
  }

  function revokeDeviceById(deviceId) {
    const devices = readDevices();
    const device = devices.find(candidate => candidate.id === deviceId && !candidate.revokedAt);
    if (!device) return false;
    device.revokedAt = new Date().toISOString();
    writeDevices(devices);
    return true;
  }

  function listDevices() {
    return readDevices().map(publicDevice);
  }

  return { clearPairingCodes: () => pairingCodes.clear(), createPairingCode, pair, authorize, rotateDevice, revokeDevice, revokeDeviceById, listDevices };
}

module.exports = { createAuthStore };
