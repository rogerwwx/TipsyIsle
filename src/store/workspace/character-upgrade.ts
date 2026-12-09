import type { ChatMessageNode, NormalizedCharacterCard, NormalizedLorebook } from '../../types';
import type { ArchivedChat } from '../chat-archives';

type Continuation = NonNullable<ArchivedChat['continuation']>;
type Binding = { primary: string | null; additional: string[] };

export function characterBooks(card: NormalizedCharacterCard) {
    return [...new Map([card.characterBook, card.embeddedLorebook].flatMap(book => book ? [[book.id, book] as const] : [])).values()];
}

export function characterUpgrade(previous: NormalizedCharacterCard, next: NormalizedCharacterCard, binding: Binding, newBinding: Binding) {
    const oldBooks = characterBooks(previous);
    const newBooks = new Map(characterBooks(next).map(book => [book.id, book]));
    const bookByOldName = new Map(oldBooks.flatMap(book => {
        const replacement = newBooks.get(book.id);
        return replacement ? [[book.name, replacement.name] as const] : [];
    }));
    const worldbooks = (books?: NormalizedLorebook[]) => books?.map(book => newBooks.get(book.id) ?? book);
    const worldbookName = (name: string | null) => name === null ? null : bookByOldName.get(name) ?? name;
    const remapBinding = (current: Binding): Binding => ({ primary: worldbookName(current.primary), additional: current.additional.map(name => bookByOldName.get(name) ?? name) });
    const characterBinding = (current?: Binding) => {
        if (!current) return current;
        if (current.primary === binding.primary && current.additional.join('\0') === binding.additional.join('\0')) return newBinding;
        return remapBinding(current);
    };
    function continuation(value?: Continuation): Continuation | undefined {
        if (!value || value.character && value.character.id !== previous.id) return value;
        return { ...value, character: next, worldbooks: worldbooks(value.worldbooks), characterBinding: characterBinding(value.characterBinding) };
    }
    function messages(nodes: ChatMessageNode[]) {
        const checkpoints = (points: ChatMessageNode['branchStates']) => points && Object.fromEntries(Object.entries(points).map(([key, point]) =>
            [key, { ...point, continuation: continuation(point.continuation)! }]));
        return nodes.map(node => node.branchStates || node.branchBases ? {
            ...node, ...(node.branchStates && { branchStates: checkpoints(node.branchStates) }), ...(node.branchBases && { branchBases: checkpoints(node.branchBases) }),
        } : node);
    }
    const archive = (chat: ArchivedChat): ArchivedChat => ({ ...chat, messages: messages(chat.messages), continuation: continuation(chat.continuation),
        ...(chat.worldbookName !== undefined && { worldbookName: worldbookName(chat.worldbookName) }) });
    return { worldbooks, worldbookName, characterBinding, remapBinding, messages, archive };
}
