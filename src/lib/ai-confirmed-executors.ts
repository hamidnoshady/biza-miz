/**
 * GH #1724 — session-bound executors for the proposal confirmation route.
 * These invoke the canonical HTTP mutation as the person who approved it, so
 * feature, app, active-branch, floor-section and project-capability checks
 * remain at the destination. They are NOT in the background/MCP registry.
 *
 * Each allowlists its own payload. A dispatcher route may have other verbs
 * (seat a reservation, launch a campaign, change a delivery's status); a
 * confirmed proposal for one verb cannot select a different one.
 */
import { isUuid } from "./uuid";

type Payload = Record<string, unknown>;
type Dispatch = (payload: Payload) => Promise<Response>;
type ConfirmedExecutor = (payload: Payload, dispatch: Dispatch) => Promise<Response> | null;

function nonBlank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function only(payload: Payload, keys: string[]): boolean {
  return Object.keys(payload).every((key) => keys.includes(key));
}

export const CONFIRMED_EXECUTORS = {
  "reservation.reschedule": (payload, dispatch) => {
    const { reservationId, reservedAt, durationMinutes, tableId, allowConflict } = payload;
    if (!isUuid(reservationId) || !only(payload, ["reservationId", "reservedAt", "durationMinutes", "tableId", "allowConflict"])) return null;
    if (reservedAt === undefined && durationMinutes === undefined && tableId === undefined) return null;
    if (reservedAt !== undefined && !nonBlank(reservedAt)) return null;
    if (durationMinutes !== undefined && (typeof durationMinutes !== "number" || !Number.isFinite(durationMinutes) || durationMinutes <= 0)) return null;
    if (tableId !== undefined && tableId !== null && !isUuid(tableId)) return null;
    if (allowConflict !== undefined && typeof allowConflict !== "boolean") return null;
    return dispatch({ reservedAt, durationMinutes, tableId, allowConflict });
  },
  "table.merge": (payload, dispatch) => {
    const { tableSessionId, action, tableId } = payload;
    if (!isUuid(tableSessionId) || action !== "merge" || !isUuid(tableId) || !only(payload, ["tableSessionId", "action", "tableId"])) return null;
    return dispatch({ action, tableId });
  },
  "courier.assign": (payload, dispatch) => {
    const { deliveryId, action, courierId } = payload;
    if (!isUuid(deliveryId) || action !== "assign" || (courierId !== null && !isUuid(courierId)) || !only(payload, ["deliveryId", "action", "courierId"])) return null;
    return dispatch({ action, courierId });
  },
  "messaging.campaign.create": (payload, dispatch) => {
    const { action, channel, name, templateId, segmentId, promotionId, projectId } = payload;
    if (action !== "campaign" || (channel !== "sms" && channel !== "email") || !nonBlank(name) || !isUuid(templateId) || !isUuid(segmentId)) return null;
    if (promotionId !== undefined && promotionId !== null && !isUuid(promotionId)) return null;
    if (projectId !== undefined && projectId !== null && !isUuid(projectId)) return null;
    if (!only(payload, ["action", "channel", "name", "templateId", "segmentId", "promotionId", "projectId"])) return null;
    return dispatch({ action, channel, name, templateId, segmentId, promotionId, projectId });
  },
  "website.post.publish": (payload, dispatch) => {
    // The CMS uses opaque IDs (not necessarily UUIDs). Require a single safe
    // path segment; publishing's canonical route accepts no body fields.
    const { postId } = payload;
    if (typeof postId !== "string" || !/^[A-Za-z0-9_-]+$/.test(postId) || !only(payload, ["postId"])) return null;
    return dispatch({});
  },
  "project.memory.add": (payload, dispatch) => {
    const { projectId, content, source } = payload;
    if (!isUuid(projectId) || !nonBlank(content) || (source !== undefined && source !== "ai") || !only(payload, ["projectId", "content", "source"])) return null;
    return dispatch({ content, source: "ai" });
  },
  "project.task.add": (payload, dispatch) => {
    const { projectId, title, source } = payload;
    if (!isUuid(projectId) || !nonBlank(title) || (source !== undefined && source !== "ai") || !only(payload, ["projectId", "title", "source"])) return null;
    return dispatch({ title, source: "ai" });
  },
} satisfies Record<string, ConfirmedExecutor>;
