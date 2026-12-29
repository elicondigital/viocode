import { existsSync } from "node:fs";
import type { Project, Room } from "@viocode/core";
import type { Store } from "./store.js";

export async function presentProject(store: Store, project: Project, userId: string, hosted: boolean): Promise<Project> {
  const localPath = await store.getUserProjectPath(userId, project.id);
  return {
    ...project,
    localPath,
    repoRoot: localPath ?? (hosted ? null : project.repoRoot),
  };
}

export async function presentProjects(store: Store, projects: Project[], userId: string, hosted: boolean): Promise<Project[]> {
  return Promise.all(projects.map((project) => presentProject(store, project, userId, hosted)));
}

export async function presentRoom(store: Store, room: Room, userId: string, hosted: boolean): Promise<Room> {
  const localPath = await store.getUserRoomPath(userId, room.id);
  return {
    ...room,
    localPath,
    workingDir: localPath ?? (hosted ? null : room.workingDir),
  };
}

export async function presentRooms(store: Store, rooms: Room[], userId: string, hosted: boolean): Promise<Room[]> {
  return Promise.all(rooms.map((room) => presentRoom(store, room, userId, hosted)));
}

export async function resolveUserWorkingDir(options: {
  store: Store;
  userId?: string;
  room: Room;
  project: Project | null;
  hosted: boolean;
  forRunner: boolean;
}): Promise<string | null> {
  const userRoom = options.userId ? await options.store.getUserRoomPath(options.userId, options.room.id) : null;
  const userProject =
    options.userId && options.project ? await options.store.getUserProjectPath(options.userId, options.project.id) : null;
  const userDir = userRoom || userProject || null;
  if (options.forRunner) {
    if (userDir) return userDir;
    if (!options.hosted) return options.room.workingDir || options.project?.repoRoot || null;
    return null;
  }
  if (userDir && existsSync(userDir)) return userDir;
  return options.room.workingDir || options.project?.repoRoot || null;
}

export const MISSING_CARD_FOLDER =
  "This card needs a folder on your computer. Open Settings and set your local folder for this project.";

export const OUTDATED_RUNNER =
  "This runner is outdated and still pins a single repository. Copy the install command in Settings and rerun it on your computer.";

export const STALE_RUNNER_UPDATE =
  "This runner is too old to update itself. Copy the install command in Personal settings and rerun it on your computer. Until then it may still start Claude with plain claude -p and block ordinary card commands.";
