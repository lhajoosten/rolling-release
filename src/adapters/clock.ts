import type { Clock } from "../ports/doctor.ts";

export const systemClock: Clock = {
  now: () => new Date(),
};
