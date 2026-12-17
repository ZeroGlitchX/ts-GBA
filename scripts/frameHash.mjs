import { createHash } from "node:crypto";

// Stable across hosts. Hash native BGR555 words before conversion or display filters.
export function frameHash(frame) {
    const bytes = Buffer.alloc(frame.length * 2);
    frame.forEach((color, i) => bytes.writeUInt16LE(color, i * 2));
    return createHash("sha256").update(bytes).digest("hex");
}
