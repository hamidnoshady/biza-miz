"use client";

export {
  WatchV20Workspace as WatchManager,
  CONDITION_GRADE_LABELS,
  REPAIR_STATUS_LABELS,
  SERIAL_STATUS_LABELS,
  SERVICE_REMINDER_STATE_LABELS,
  type RepairPart,
  type RepairStatus,
  type RepairTicket,
  type SerialStatus,
  type SerialUnit,
  type ServiceReminder,
  type ServiceReminderState,
  type WatchModel,
} from "./v20/watch-v20";
export type { Runner } from "../industry-manager-shell";
