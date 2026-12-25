const { randomUUID } = require('crypto');
const { validateEvent } = require('../../shared/companion/contracts');

function createEventBus({ replayLimit = 1000 } = {}) {
  const epoch = randomUUID();
  const listeners = new Set();
  const events = [];
  let sequence = 0;
  let eventRevision = 0;
  let replayBytes = 0;

  function publish(input) {
    // Envelope fields belong to the bus. Domain revisions live in `data` and must
    // never be able to move the replay cursor backwards or duplicate a revision.
    const {
      id: ignoredId, epoch: ignoredEpoch, revision: ignoredRevision,
      timestamp: ignoredTimestamp, ...payload
    } = input || {};
    const event = {
      ...payload,
      id: `event-${++sequence}`,
      epoch,
      revision: ++eventRevision,
      timestamp: new Date().toISOString(),
      data: payload.data || {},
    };
    const validation = validateEvent(event);
    if (!validation.success) throw new TypeError(`Invalid companion event: ${validation.errors?.[0]?.message || 'contract mismatch'}`);
    const bytes = Buffer.byteLength(JSON.stringify(event));
    events.push({ event, bytes });
    replayBytes += bytes;
    while (events.length > replayLimit || replayBytes > 5 * 1024 * 1024) {
      replayBytes -= events.shift().bytes;
    }
    for (const listener of listeners) {
      try { listener(event); } catch { /* one subscriber cannot break publication */ }
    }
    return event;
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function snapshotSince(requestedEpoch, lastEventId) {
    if (requestedEpoch !== epoch) return { epoch, events: [], reset: true };
    const index = events.findIndex(entry => entry.event.id === lastEventId);
    if (index < 0) return { epoch, events: [], reset: true };
    return { epoch, events: events.slice(index + 1).map(entry => entry.event), reset: false };
  }

  return { epoch, publish, subscribe, snapshotSince };
}

module.exports = { createEventBus };
