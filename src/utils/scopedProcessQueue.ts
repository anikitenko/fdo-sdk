import type { ScopedProcessGap, ScopedProcessTerminal } from "./scopedProcesses";

export type ProcessBytes = {
    type: "output"; sessionId: string; stream: "stdout" | "stderr";
    sequence: number; data: Uint8Array;
};
export type ProcessPacket = ProcessBytes | ScopedProcessGap | ScopedProcessTerminalEvent;
export type ScopedProcessTerminalEvent = { type: "terminal"; sessionId: string; result: ScopedProcessTerminal };

export class ScopedProcessQueue {
    private data: ProcessBytes[] = [];
    private bytes = 0;
    private gaps = new Map<"stdout" | "stderr", ScopedProcessGap>();
    private terminal?: ScopedProcessTerminalEvent;

    push(packet: ProcessPacket): void {
        if (packet.type === "terminal") { this.terminal = packet; return; }
        if (packet.type === "gap") { this.gap(packet); return; }
        if (!packet.data.byteLength) return;
        this.data.push(packet);
        this.bytes += packet.data.byteLength;
        while (this.bytes > 131072 || this.data.length > 256) {
            const lost = this.data.shift()!;
            this.bytes -= lost.data.byteLength;
            this.gap({
                type: "gap", sessionId: lost.sessionId, stream: lost.stream,
                fromSequence: lost.sequence, toSequence: lost.sequence, droppedBytes: lost.data.byteLength,
            });
        }
    }

    private gap(value: ScopedProcessGap): void {
        const gap = { ...value };
        const previous = this.gaps.get(value.stream);
        if (previous) {
            gap.fromSequence = Math.min(gap.fromSequence, previous.fromSequence);
            gap.toSequence = Math.max(gap.toSequence, previous.toSequence);
            gap.droppedBytes += previous.droppedBytes;
        }
        // A later upstream gap subsumes buffered predecessors in the same stream.
        this.data = this.data.filter(item => {
            if (item.stream !== value.stream || item.sequence > gap.toSequence) return true;
            this.bytes -= item.data.byteLength;
            gap.fromSequence = Math.min(gap.fromSequence, item.sequence);
            gap.droppedBytes += item.data.byteLength;
            return false;
        });
        this.gaps.set(value.stream, gap);
    }

    shift(): ProcessPacket | undefined {
        const stream = this.gaps.keys().next().value;
        if (stream) {
            const gap = this.gaps.get(stream)!;
            this.gaps.delete(stream);
            return gap;
        }
        const item = this.data.shift();
        if (item) { this.bytes -= item.data.byteLength; return item; }
        const terminal = this.terminal;
        this.terminal = undefined;
        return terminal;
    }

    clear(): void {
        this.data = [];
        this.bytes = 0;
        this.gaps.clear();
        this.terminal = undefined;
    }
}
