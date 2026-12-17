import type { SampleSink } from "./sound.js";

// The four native rates are integer multiples of 32768 Hz. Average the higher
// rates over one output interval, then let Web Audio convert to the device rate.
const rate = 32768;
const blockSize = 512;
const lead = 0.025;
const maxQueue = 0.080;

export class AudioOutput {
    private context?: AudioContext;
    private gain?: GainNode;
    private level = 0;
    private readonly sources = new Set<AudioBufferSourceNode>();
    private next = 0;
    private readonly left = new Float32Array(blockSize);
    private readonly right = new Float32Array(blockSize);
    private position = 0;
    private weight = 0;
    private sumLeft = 0;
    private sumRight = 0;

    set volume(level: number) {
        this.level = level;
        if (this.gain) this.gain.gain.value = level;
    }

    async enable() {
        if (!this.context) {
            const context = new AudioContext();
            const gain = context.createGain();
            gain.gain.value = this.level;
            gain.connect(context.destination);
            context.onstatechange = () => {
                if (context.state !== "running") this.clear();
            };
            this.context = context;
            this.gain = gain;
        }
        await this.context.resume();
    }

    clear() {
        for (const source of this.sources) {
            source.onended = null;
            source.stop();
            source.disconnect();
        }
        this.sources.clear();
        this.next = this.position = this.weight = this.sumLeft = this.sumRight = 0;
    }

    readonly sample: SampleSink = (left, right, nativeRate) => {
        const context = this.context;
        if (!context || context.state !== "running") return;
        const weight = rate / nativeRate;
        const used = Math.min(weight, 1 - this.weight);
        this.sumLeft += left * used;
        this.sumRight += right * used;
        this.weight += used;
        if (this.weight < 1) return;
        this.left[this.position] = this.sumLeft / 512;
        this.right[this.position] = this.sumRight / 512;
        // A resolution change can straddle an output boundary.
        this.weight = weight - used;
        this.sumLeft = left * this.weight;
        this.sumRight = right * this.weight;
        if (++this.position < blockSize) return;
        this.position = 0;
        const now = context.currentTime;
        if (this.next < now + .002) this.next = now + lead;
        // A slow tab or a producer running ahead must never build an unbounded queue.
        if (this.next + blockSize / rate > now + maxQueue) return;
        const buffer = context.createBuffer(2, blockSize, rate);
        buffer.copyToChannel(this.left, 0);
        buffer.copyToChannel(this.right, 1);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(this.gain!);
        source.onended = () => {
            source.disconnect();
            this.sources.delete(source);
        };
        this.sources.add(source);
        source.start(this.next);
        this.next += buffer.duration;
    };
}
