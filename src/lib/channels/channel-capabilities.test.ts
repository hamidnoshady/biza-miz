import { describe, expect, it } from "vitest";
import {
  CHANNEL_DEFINITIONS,
  CHANNEL_KEYS,
  CHANNEL_OPERATIONS,
  CHANNEL_OPERATION_LABELS,
  availableChannels,
  channelCanSend,
  channelDefinition,
  channelStateLabel,
  channelSupports,
  isChannelKey,
} from "./channel-capabilities";

describe("channel capability contract", () => {
  it("gives every channel a label, a limitation and a complete operation map", () => {
    for (const key of CHANNEL_KEYS) {
      const channel = CHANNEL_DEFINITIONS[key];
      expect(channel.key).toBe(key);
      expect(channel.label.trim().length).toBeGreaterThan(0);
      expect(channel.limitation.trim().length).toBeGreaterThan(0);
      for (const operation of CHANNEL_OPERATIONS) {
        expect(typeof channel.operations[operation], `${key}.${operation}`).toBe("boolean");
        expect(CHANNEL_OPERATION_LABELS[operation].trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("never claims a send capability without a verified provider path", () => {
    // None of today's channels has a verified outbound messaging API for
    // customer conversations. If one is added, this pin must change with the
    // implementation — not before it.
    for (const key of CHANNEL_KEYS) {
      expect(channelCanSend(key), key).toBe(false);
    }
  });

  it("keeps Instagram and WhatsApp unavailable and silent", () => {
    for (const key of ["instagram", "whatsapp"] as const) {
      const channel = channelDefinition(key);
      expect(channel.availability).toBe("unavailable");
      for (const operation of CHANNEL_OPERATIONS) {
        expect(channel.operations[operation], `${key}.${operation}`).toBe(false);
      }
      expect(channelStateLabel(key)).toBe("غیرفعال");
    }
    expect(availableChannels().map((channel) => channel.key)).not.toContain("instagram");
    expect(availableChannels().map((channel) => channel.key)).not.toContain("whatsapp");
  });

  it("admits WooCommerce order events but not chat", () => {
    expect(channelSupports("woocommerce", "receiveOrderEvents")).toBe(true);
    expect(channelSupports("woocommerce", "receiveMessages")).toBe(false);
    expect(channelSupports("woocommerce", "fetchHistory")).toBe(false);
    expect(channelSupports("woocommerce", "attachMedia")).toBe(false);
    expect(channelSupports("woocommerce", "deliveryState")).toBe(false);
  });

  it("keeps Telegram to identity until customer conversations are implemented", () => {
    expect(channelSupports("telegram", "receiveMessages")).toBe(false);
    expect(channelSupports("telegram", "sendMessages")).toBe(false);
    expect(channelDefinition("telegram").limitation).toContain("کارکنان");
  });

  it("allows a manual inquiry without pretending it was sent by us", () => {
    expect(channelSupports("manual", "logManualInquiry")).toBe(true);
    expect(channelSupports("manual", "sendMessages")).toBe(false);
    expect(channelSupports("manual", "deliveryState")).toBe(false);
  });

  it("fails closed for unknown channels and operations", () => {
    expect(isChannelKey("telegram")).toBe(true);
    expect(isChannelKey("twitter")).toBe(false);
    expect(channelSupports("twitter", "receiveMessages")).toBe(false);
    expect(channelCanSend("")).toBe(false);
  });
});
