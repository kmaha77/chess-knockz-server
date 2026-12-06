/**
 * Remove all player-keyed data from the in-memory multiplayer store.
 * Match rows are removed as a whole because their PGN and result metadata may
 * contain the deleted player's name, ID, rating, or moves.
 */
export function purgePlayerData(store, playerId) {
  if (!store || typeof store !== 'object' || !playerId) {
    throw new TypeError('A store and player ID are required.');
  }

  const removedPlayer = Object.hasOwn(store.players || {}, playerId);
  if (store.players) delete store.players[playerId];

  let removedDeviceMappings = 0;
  for (const [deviceDigest, mappedPlayerId] of Object.entries(store.devices || {})) {
    if (mappedPlayerId === playerId) {
      delete store.devices[deviceDigest];
      removedDeviceMappings += 1;
    }
  }

  const previousMatches = Array.isArray(store.matches) ? store.matches : [];
  store.matches = previousMatches.filter(match =>
    match?.white?.id !== playerId && match?.black?.id !== playerId
  );
  const removedMatches = previousMatches.length - store.matches.length;

  let removedStoredRooms = 0;
  for (const [roomId, room] of Object.entries(store.rooms || {})) {
    if (Array.isArray(room?.players) && room.players.some(player => player?.id === playerId)) {
      delete store.rooms[roomId];
      removedStoredRooms += 1;
    }
  }

  return { removedPlayer, removedDeviceMappings, removedMatches, removedStoredRooms };
}
