export async function activateArea(client: any, workspaceId: string, area: string, expectedRevision?: number, currentThread: 'chat' | 'roleplay' = 'chat') {
  return client.activateSession({
    workspaceId,
    area,
    thread: area === 'roleplay' ? 'roleplay' : area === 'chat' ? 'chat' : currentThread,
    ...(expectedRevision !== undefined ? { expectedRevision } : {}),
  });
}

export function areaCapability(area: string) {
  return area === 'chat' || area === 'roleplay' ? 'full' : 'shell';
}
