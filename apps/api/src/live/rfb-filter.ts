/**
 * Server-side filter for the client→server half of an RFB (VNC) stream.
 *
 * The live view is always visible, but keyboard/mouse/clipboard input may only
 * reach the browser while a human has taken over. noVNC's viewOnly flag is a
 * client-side setting, so the proxy enforces it by parsing the RFB client
 * messages and dropping input events when `allowInput()` is false.
 *
 * Handshake (RFB 3.8, security "None"): 12-byte ProtocolVersion, 1-byte
 * security type, 1-byte ClientInit — passed through unchanged.
 */

const Phase = { Version: 0, Security: 1, ClientInit: 2, Messages: 3 } as const;
type Phase = (typeof Phase)[keyof typeof Phase];

/** KeyEvent, PointerEvent, ClientCutText, QEMU client message (extended key events). */
export const INPUT_MESSAGE_TYPES = new Set([4, 5, 6, 255]);

export class RfbClientFilter {
  private phase: Phase = Phase.Version;
  private buf: Buffer = Buffer.alloc(0);
  private readonly allowInput: () => boolean;
  private readonly onInput?: () => void;

  constructor(allowInput: () => boolean, onInput?: () => void) {
    this.allowInput = allowInput;
    this.onInput = onInput;
  }

  /** Feeds client bytes; returns the bytes to forward. Throws on unknown/invalid messages. */
  push(chunk: Buffer): Buffer {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out: Buffer[] = [];
    for (;;) {
      const need = this.nextLength();
      if (need === null || this.buf.length < need) break;
      const msg = this.buf.subarray(0, need);
      this.buf = this.buf.subarray(need);
      if (this.phase !== Phase.Messages) {
        this.phase = (this.phase + 1) as Phase;
        out.push(msg);
        continue;
      }
      const type = msg[0]!;
      if (INPUT_MESSAGE_TYPES.has(type)) {
        if (!this.allowInput()) continue;
        this.onInput?.();
      }
      out.push(msg);
    }
    if (this.buf.length > 1 << 20) throw new Error("rfb message too large");
    return out.length === 1 ? out[0]! : Buffer.concat(out);
  }

  /** Length of the next complete unit, or null if more bytes are needed to tell. */
  private nextLength(): number | null {
    const b = this.buf;
    switch (this.phase) {
      case Phase.Version:
        return 12;
      case Phase.Security:
      case Phase.ClientInit:
        return 1;
      case Phase.Messages:
        break;
    }
    if (b.length < 1) return null;
    switch (b[0]) {
      case 0: // SetPixelFormat
        return 20;
      case 2: // SetEncodings: 1 + 1 pad + u16 count + count * 4
        return b.length < 4 ? null : 4 + b.readUInt16BE(2) * 4;
      case 3: // FramebufferUpdateRequest
        return 10;
      case 4: // KeyEvent
        return 8;
      case 5: // PointerEvent
        return 6;
      case 6: {
        // ClientCutText: 1 + 3 pad + s32 length + text. A negative length is the
        // Extended Clipboard pseudo-message; its payload is |length| bytes.
        if (b.length < 8) return null;
        const len = Math.abs(b.readInt32BE(4));
        if (len > 1 << 20) throw new Error("clipboard text too large");
        return 8 + len;
      }
      case 150: // EnableContinuousUpdates
        return 10;
      case 248: // ClientFence: 1 + 3 pad + 4 flags + 1 len + payload
        return b.length < 9 ? null : 9 + b[8]!;
      case 250: // xvp
        return 4;
      case 251: // SetDesktopSize: 1 + 1 pad + 2 w + 2 h + 1 n + 1 pad + n * 16
        return b.length < 8 ? null : 8 + b[6]! * 16;
      case 255: // QEMU client message; submessage 0 = extended key event (12 bytes)
        if (b.length < 2) return null;
        if (b[1] === 0) return 12;
        throw new Error("unsupported QEMU client message");
      default:
        throw new Error(`unknown RFB client message ${b[0]}`);
    }
  }
}
