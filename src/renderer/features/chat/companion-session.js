function applyRemoteSession({ session, currentRevision, handleSelectChat, setActiveWorkspaceView, onApplied, force = false }) {
  if (!session || !Number.isFinite(session.revision) || (!force && session.revision <= currentRevision)) return false;
  if (session.workspaceId && typeof handleSelectChat === 'function') {
    handleSelectChat(session.workspaceId, { thread: session.thread });
  }
  if (session.area && typeof setActiveWorkspaceView === 'function') {
    setActiveWorkspaceView(session.area);
  }
  onApplied?.(session);
  return true;
}

module.exports = { applyRemoteSession };
