import { describe, expect, it, vi } from "vitest";
import { ACK_BATCH_LENGTH, createOutputAcker } from "./outputAck";

describe("createOutputAcker", () => {
  it("does not ack small interactive output", () => {
    const ack = vi.fn();
    const parsed = createOutputAcker(ack);
    parsed(1, 10);
    parsed(2, 10);
    expect(ack).not.toHaveBeenCalled();
  });

  it("acks the latest sequence once a batch is parsed, then starts over", () => {
    const ack = vi.fn();
    const parsed = createOutputAcker(ack);
    parsed(1, ACK_BATCH_LENGTH - 1);
    parsed(2, 1);
    parsed(3, 1);
    expect(ack.mock.calls).toEqual([[2]]);
  });
});
