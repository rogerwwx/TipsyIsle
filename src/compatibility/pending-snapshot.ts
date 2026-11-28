import type { CompatSnapshotDelta } from './contracts';

/** 结算期间只保留各字段的最新状态，避免逐 token 的历史快照堆积。 */
export class PendingCompatibilitySnapshot {
    private value?: CompatSnapshotDelta;
    private messages = new Map<string, CompatSnapshotDelta['messages'][number]>();

    push(delta: CompatSnapshotDelta): void {
        const previous = this.value;
        if (!previous || previous.session !== delta.session || previous.branchEpoch !== delta.branchEpoch) this.clear();
        else if (delta.revision < previous.revision) return;
        const prior = this.value;
        for (const message of delta.messages) this.messages.set(message.id, message);
        const live = new Set(delta.order);
        for (const id of this.messages.keys()) if (!live.has(id)) this.messages.delete(id);
        this.value = { ...prior, ...delta,
            chatMetadata: delta.chatMetadata === undefined ? prior?.chatMetadata : delta.chatMetadata,
            scopes: { ...prior?.scopes, ...delta.scopes },
            assetCatalog: { ...prior?.assetCatalog, ...delta.assetCatalog },
            messages: [],
        };
    }

    take(): CompatSnapshotDelta | undefined {
        const value = this.value;
        const result = value && { ...value, messages: value.order.flatMap(id => this.messages.get(id) ?? []) };
        this.clear();
        return result;
    }

    clear(): void { this.value = undefined; this.messages.clear(); }
}
