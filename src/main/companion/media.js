const fs = require('fs');
const path = require('path');
const { createHmac, randomBytes, timingSafeEqual } = require('crypto');

const MIME_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
};

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function createMediaService(db, dataDir) {
  const secret = randomBytes(32);
  const realDataDir = fs.existsSync(dataDir) ? fs.realpathSync(dataDir) : path.resolve(dataDir);
  const signatureFor = (mediaId, expires) => createHmac('sha256', secret)
    .update(`${mediaId}:${expires}`).digest('hex');

  function storedPath(stored) {
    if (!stored || typeof stored !== 'string') return null;
    const base = path.isAbsolute(stored) ? path.resolve(dataDir) : realDataDir;
    const absolute = path.isAbsolute(stored)
      ? path.normalize(stored)
      : path.normalize(path.join(base, ...stored.split('/')));
    const relative = path.relative(base, absolute);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
    if (!MIME_TYPES[path.extname(absolute).toLowerCase()]) return null;
    if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) return null;
    const real = fs.realpathSync(absolute);
    const realRelative = path.relative(realDataDir, real);
    if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) return null;
    return real;
  }

  function resolveMedia(mediaId) {
    if (typeof mediaId !== 'string' || mediaId.includes('..') || /[\\/]/.test(mediaId)) return null;
    const parts = mediaId.split(':');
    let stored = null;
    if (parts.length === 3 && parts[0] === 'portrait' && hasTable(db, 'worldbuild_entity_images')) {
      const row = db.prepare("SELECT image_path FROM worldbuild_entity_images WHERE workspace_id = ? AND entity_id = ? AND kind = 'portrait'")
        .get(parts[1], parts[2]);
      stored = row?.image_path;
    } else if (parts.length === 3 && parts[0] === 'background' && hasTable(db, 'roleplay_location_backgrounds')) {
      const row = db.prepare('SELECT image_path FROM roleplay_location_backgrounds WHERE workspace_id = ? AND location_id = ?')
        .get(parts[1], parts[2]);
      stored = row?.image_path;
    } else if (parts.length === 2 && parts[0] === 'cover' && hasTable(db, 'chats')) {
      stored = db.prepare('SELECT backgroundImage FROM chats WHERE id = ?').get(parts[1])?.backgroundImage;
    }
    const absolute = storedPath(stored);
    return absolute ? { path: absolute, mimeType: MIME_TYPES[path.extname(absolute).toLowerCase()] } : null;
  }

  function signMediaUrl(mediaId) {
    const expires = Date.now() + 5 * 60 * 1000;
    const signature = signatureFor(mediaId, expires);
    return `/api/v1/media/${encodeURIComponent(mediaId)}?expires=${expires}&signature=${signature}`;
  }

  function verifyMediaSignature(mediaId, expires, signature) {
    const expiry = Number(expires);
    if (!Number.isFinite(expiry) || expiry < Date.now() || typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature)) return false;
    const expected = Buffer.from(signatureFor(mediaId, expiry), 'hex');
    const actual = Buffer.from(signature, 'hex');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  return { resolveMedia, signMediaUrl, verifyMediaSignature };
}

module.exports = { createMediaService };
