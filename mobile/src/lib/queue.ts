import { api } from "@/lib/api";

export type QueueMatched = {
  status: "matched";
  room: string;
  url: string;
  token: string;
  partner: string;
};

export type QueueWaiting = {
  status: "waiting";
  position: number;
};

export type QueueIdle = {
  status: "idle";
};

export type QueueState = QueueMatched | QueueWaiting | QueueIdle;

/** Puts the signed-in user in the random-call queue (or returns an existing match). */
export function joinQueue() {
  return api.post<QueueState>("/queue/join");
}

/** Heartbeat + poll while waiting; returns a match as soon as one is made. */
export function getQueueStatus() {
  return api.get<QueueState>("/queue/status");
}

/** Leaves the queue and frees the partner if we were already matched. */
export function leaveQueue() {
  return api.post("/queue/leave");
}
