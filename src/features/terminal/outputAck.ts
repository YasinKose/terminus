/**
 * Must stay well below the backend window (`MAX_UNACKED_BYTES`, 1 MiB): a
 * UTF-16 unit is at most 3 UTF-8 bytes, so 128 Ki units are at most 384 KiB.
 */
export const ACK_BATCH_LENGTH = 128 * 1024;

/**
 * Tells the backend how far the terminal has parsed. Acks are cumulative and
 * batched, so interactive output costs no extra IPC.
 */
export function createOutputAcker(
  ack: (seq: number) => void,
): (seq: number, length: number) => void {
  let pending = 0;
  return (seq, length) => {
    pending += length;
    if (pending < ACK_BATCH_LENGTH) return;
    pending = 0;
    ack(seq);
  };
}
