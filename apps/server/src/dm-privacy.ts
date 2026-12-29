import type { AgentMemory, Room } from "@viocode/core";
import type { Store } from "./store.js";

export async function memoryAllowedForViewer(store: Store, memory: AgentMemory, _userId: string): Promise<boolean> {
  if (!memory.sourceRoomId) return true;
  const room = await store.getRoom(memory.sourceRoomId);
  if (!room || room.kind !== "dm") return true;
  return false;
}

export async function filterMemoriesForViewer(store: Store, memories: AgentMemory[], userId: string): Promise<AgentMemory[]> {
  const visible: AgentMemory[] = [];
  for (const memory of memories) {
    if (await memoryAllowedForViewer(store, memory, userId)) visible.push(memory);
  }
  return visible;
}

export async function memoryAllowedForRun(store: Store, memory: AgentMemory, room: Room): Promise<boolean> {
  if (!memory.sourceRoomId) return true;
  const source = await store.getRoom(memory.sourceRoomId);
  if (!source || source.kind !== "dm") return true;
  return room.kind === "dm" && source.id === room.id;
}

export async function filterMemoriesForRun(store: Store, memories: AgentMemory[], room: Room): Promise<AgentMemory[]> {
  const visible: AgentMemory[] = [];
  for (const memory of memories) {
    if (await memoryAllowedForRun(store, memory, room)) visible.push(memory);
  }
  return visible;
}
