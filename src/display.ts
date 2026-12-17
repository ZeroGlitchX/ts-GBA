import { frameClocks } from "./video.js";
import { masterClock } from "./sound.js";

export const interval = frameClocks * 1000 / masterClock;

// Advance only whole emulated frames. Rebase after a long stall instead of
// building an unbounded backlog. Only the last frame in a batch is displayed.
export class FrameClock {
    private deadline?: number;

    reset() { this.deadline = undefined; }

    due(now: number) {
        if (this.deadline === undefined || now - this.deadline > 3 * interval) this.deadline = now;
        let count = 0;
        while (now >= this.deadline) {
            this.deadline += interval;
            count++;
        }
        return count;
    }
}

// Host-only conversion. Never modify the machine's native 15-bit framebuffer.
export function convertFrame(frame: Uint16Array, data: Uint8ClampedArray) {
    for (let i = 0; i < frame.length; i++) {
        const p = frame[i];
        data[i * 4] = (p & 31) * 255 / 31;
        data[i * 4 + 1] = ((p >> 5) & 31) * 255 / 31;
        data[i * 4 + 2] = ((p >> 10) & 31) * 255 / 31;
        data[i * 4 + 3] = 255;
    }
}
